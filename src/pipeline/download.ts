import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";

import type {
  BookInfo,
  ChapterRef,
  ContentBlock,
  VolumeRef,
} from "../model.ts";
import type { EpubImage } from "../render/epub/build.ts";
import type { ChapterRecord } from "../store/book-store.ts";
import type { Session, SessionOptions } from "./session.ts";

import { SiteFormatError } from "../errors.ts";
import { buildVolumeEpub } from "../render/epub/build.ts";
import { volumeFileName } from "../render/filename.ts";
import { chapterIdFromUrl, parseBookId } from "../site/urls.ts";
import { BookStore } from "../store/book-store.ts";
import { isNotFound, writeFileAtomic } from "../store/files.ts";
import { sha256 } from "../store/machine-store.ts";
import { enrichInfoFromPage, refreshBook } from "./book.ts";
import { ImageQueue } from "./images.ts";
import { parseVolumeSelection } from "./select.ts";
import { openSession } from "./session.ts";

/** Bump when the EPUB output changes, so cached volumes are rebuilt. */
const RENDER_VERSION = 1;

/** A chapter longer than this many pages is treated as a navigation loop. */
const MAX_PAGES_PER_CHAPTER = 500;

export interface DownloadOptions extends SessionOptions {
  /** Book id or any tw.linovelib.com URL of the book. */
  book: string;
  /** Rebuild EPUB files even when their content did not change. */
  force?: boolean;
  /** Directory the EPUB files are written to. */
  outDir: string;
  /** 1-based volume selection, e.g. `1-3,5`. Defaults to every volume. */
  volumes?: string | undefined;
}

export interface VolumeResult {
  chapters: number;
  images: number;
  missingImages: number;
  pages: number;
  path: string;
  position: number;
  /** `written` when the file was (re)built, `unchanged` when it was up to date. */
  status: "unchanged" | "written";
  title: string;
  volumeId: string;
}

export interface DownloadResult {
  bookId: string;
  title: string;
  volumes: VolumeResult[];
  warnings: string[];
}

interface Context {
  images: ImageQueue;
  options: DownloadOptions;
  session: Session;
  store: BookStore;
  warnings: string[];
}

/**
 * Downloads the selected volumes of a book into the cache and writes one EPUB
 * per volume. Safe to interrupt and run again: finished pages, chapters and
 * images are kept, and only what is missing is fetched. Running it again on a
 * book that is still being serialized fetches the new chapters and rebuilds
 * only the volumes that changed.
 */
export async function downloadBook(
  options: DownloadOptions,
): Promise<DownloadResult> {
  const bookId = parseBookId(options.book);
  const session = await openSession(options);
  const store = await BookStore.open(session.cacheDir, bookId);
  const warnings: string[] = [];
  const warn = (message: string): void => {
    warnings.push(message);
    session.log.warn(message);
  };
  const log = {
    debug: (message: string) => session.log.debug(message),
    info: (message: string) => session.log.info(message),
    warn,
  };
  const ctx: Context = {
    images: new ImageQueue(session.client, store, log),
    options,
    session: { ...session, log },
    store,
    warnings,
  };

  try {
    const catalog = await refreshBook(session, store);
    const positions = parseVolumeSelection(
      options.volumes,
      catalog.volumes.length,
    );
    const rendering: Promise<VolumeResult>[] = [];

    for (const position of positions) {
      const volume = await resolveVolume(ctx, position - 1);
      session.log.info(
        `volume ${position}/${catalog.volumes.length}: ${volume.title}`,
      );
      await downloadVolumeText(ctx, position - 1, volume);
      // Images and the EPUB are finished in the background while the next
      // volume's text is fetched.
      // Chapters may have been resolved while walking; render what is stored now.
      const render = renderVolume(
        ctx,
        position,
        requireVolume(ctx, position - 1),
      );
      render.catch(() => undefined);
      rendering.push(render);
    }

    const volumes = await Promise.all(rendering);
    return { bookId, title: store.info?.title ?? bookId, volumes, warnings };
  } finally {
    await store.save();
    await session.close();
  }
}

/** Makes sure every chapter of a volume has a link, reading the volume page if needed. */
async function resolveVolume(ctx: Context, index: number): Promise<VolumeRef> {
  const volume = requireVolume(ctx, index);
  if (volume.chapters.every((chapter) => chapter.kind === "resolved")) {
    return volume;
  }

  const fromPage = await ctx.session.client.fetchVolumeChapters(volume);
  const chapters =
    fromPage.length === volume.chapters.length
      ? volume.chapters.map((chapter, i) =>
          chapter.kind === "resolved" ? chapter : (fromPage[i] ?? chapter),
        )
      : fromPage.length > 0 &&
          fromPage.every((chapter) => chapter.kind === "resolved")
        ? fromPage
        : volume.chapters;
  return updateVolume(ctx, index, { ...volume, chapters });
}

async function downloadVolumeText(
  ctx: Context,
  index: number,
  volume: VolumeRef,
): Promise<void> {
  const { log } = ctx.session;
  let current = volume;

  for (let i = 0; i < current.chapters.length; i++) {
    let chapter = current.chapters[i] as ChapterRef;

    if (chapter.kind === "unresolved") {
      const resolved = resolveFromNavigation(ctx, index, i);
      if (!resolved) {
        throw new SiteFormatError(
          `chapter "${chapter.title}" in volume "${current.title}" has no link (${chapter.rawHref}), ` +
            "and the previous chapter does not lead to it",
          {
            hint: "Download the volume before it first, or report this so the parser can be fixed.",
          },
        );
      }
      log.debug(
        `resolved "${chapter.title}" from the previous chapter's next link: ${resolved.url}`,
      );
      chapter = { ...resolved, title: chapter.title };
      current = await updateVolume(ctx, index, {
        ...current,
        chapters: current.chapters.map((item, j) => (j === i ? chapter : item)),
      });
    }

    if (chapter.kind !== "resolved") continue;
    const record = await downloadChapter(ctx, chapter);
    checkNavigation(ctx, index, i, chapter.title, record);
  }
}

async function downloadChapter(
  ctx: Context,
  chapter: Extract<ChapterRef, { kind: "resolved" }>,
): Promise<ChapterRecord> {
  const { client, log } = ctx.session;
  const { store } = ctx;
  const done = store.chapter(chapter.chapterId);
  if (done) {
    return done;
  }

  const stored = await store.loadPages(chapter.chapterId);
  for (const page of stored) enqueueImages(ctx, page.blocks);
  const last = stored.at(-1);
  let url: string | undefined = last ? last.nextUrl : chapter.url;
  let pageCount = stored.length;
  const visited = new Set(stored.map((page) => page.url));

  if (last && !(url && chapterIdFromUrl(url) === chapter.chapterId)) {
    return finishChapter(ctx, chapter.chapterId, pageCount, url);
  }

  log.info(
    `  ${chapter.title}${pageCount > 0 ? ` (resuming at page ${pageCount + 1})` : ""}`,
  );

  while (url) {
    if (visited.has(url) || pageCount >= MAX_PAGES_PER_CHAPTER) {
      throw new SiteFormatError(`chapter navigation loops at ${url}`);
    }
    visited.add(url);

    const page = await client.fetchChapterPage(url, (name, html) =>
      store.saveDebugPage(name, html),
    );
    if (page.chapterId !== chapter.chapterId) {
      throw new SiteFormatError(
        `${url} belongs to chapter ${page.chapterId}, expected chapter ${chapter.chapterId}`,
      );
    }

    pageCount++;
    page.pageNumber = pageCount;
    await store.savePage(page);
    enrichInfoFromPage(store, page);
    enqueueImages(ctx, page.blocks);

    const next = page.nextUrl;
    if (next && chapterIdFromUrl(next) === chapter.chapterId) {
      url = next;
      continue;
    }
    return finishChapter(ctx, chapter.chapterId, pageCount, next);
  }

  throw new SiteFormatError(`chapter ${chapter.chapterId} has no pages`);
}

async function finishChapter(
  ctx: Context,
  chapterId: string,
  pageCount: number,
  nextUrl: string | undefined,
): Promise<ChapterRecord> {
  const record: ChapterRecord = { pageCount };
  const nextChapterId = nextUrl ? chapterIdFromUrl(nextUrl) : undefined;
  if (nextUrl && nextChapterId) {
    record.nextChapterUrl = nextUrl;
    record.nextChapterId = nextChapterId;
  }
  ctx.store.completeChapter(chapterId, record);
  await ctx.store.save();
  return record;
}

/** Uses the previous chapter's "next" link for a chapter the catalog shows without a link. */
function resolveFromNavigation(
  ctx: Context,
  volumeIndex: number,
  chapterIndex: number,
): Extract<ChapterRef, { kind: "resolved" }> | undefined {
  const previous = previousChapter(ctx, volumeIndex, chapterIndex);
  if (previous?.kind !== "resolved") return undefined;
  const record = ctx.store.chapter(previous.chapterId);
  if (!record?.nextChapterUrl || !record.nextChapterId) return undefined;

  const known = (ctx.store.catalog?.volumes ?? []).some((volume) =>
    volume.chapters.some(
      (chapter) =>
        chapter.kind === "resolved" &&
        chapter.chapterId === record.nextChapterId,
    ),
  );
  if (known) return undefined;
  return {
    chapterId: record.nextChapterId,
    kind: "resolved",
    title: "",
    url: record.nextChapterUrl,
  };
}

/** Warns when a chapter's "next" link does not lead where the catalog says. */
function checkNavigation(
  ctx: Context,
  volumeIndex: number,
  chapterIndex: number,
  title: string,
  record: ChapterRecord,
): void {
  const expected = nextChapter(ctx, volumeIndex, chapterIndex);
  if (expected?.kind !== "resolved" || !record.nextChapterId) return;
  if (expected.chapterId !== record.nextChapterId) {
    const message =
      `the page after "${title}" is chapter ${record.nextChapterId}, ` +
      `but the catalog lists "${expected.title}" (${expected.chapterId}) next; following the catalog`;
    if (!ctx.warnings.includes(message)) ctx.session.log.warn(message);
  }
}

function previousChapter(
  ctx: Context,
  volumeIndex: number,
  chapterIndex: number,
): ChapterRef | undefined {
  const volumes = ctx.store.catalog?.volumes ?? [];
  if (chapterIndex > 0) return volumes[volumeIndex]?.chapters[chapterIndex - 1];
  return volumes[volumeIndex - 1]?.chapters.at(-1);
}

function nextChapter(
  ctx: Context,
  volumeIndex: number,
  chapterIndex: number,
): ChapterRef | undefined {
  const volumes = ctx.store.catalog?.volumes ?? [];
  const chapters = volumes[volumeIndex]?.chapters ?? [];
  if (chapterIndex + 1 < chapters.length) return chapters[chapterIndex + 1];
  return volumes[volumeIndex + 1]?.chapters[0];
}

function enqueueImages(ctx: Context, blocks: ContentBlock[]): void {
  for (const block of blocks) {
    if (block.kind === "image") void ctx.images.enqueue(block.url);
  }
}

async function renderVolume(
  ctx: Context,
  position: number,
  volume: VolumeRef,
): Promise<VolumeResult> {
  const { store } = ctx;
  const info = store.info as BookInfo;

  const chapters: { blocks: ContentBlock[]; title: string }[] = [];
  let pageTotal = 0;
  for (const chapter of volume.chapters) {
    if (chapter.kind !== "resolved") continue;
    const pages = await store.loadPages(chapter.chapterId);
    pageTotal += pages.length;
    chapters.push({
      blocks: pages.flatMap((page) => page.blocks),
      title: chapter.title || pages[0]?.chapterTitle || chapter.chapterId,
    });
  }

  const imageUrls = [
    ...new Set(
      chapters.flatMap((chapter) =>
        chapter.blocks.flatMap((block) =>
          block.kind === "image" ? [block.url] : [],
        ),
      ),
    ),
  ];
  const coverUrl = volume.coverUrl ?? info.coverUrl;
  await ctx.images.settle(coverUrl ? [...imageUrls, coverUrl] : imageUrls);

  const images = new Map<string, EpubImage>();
  let missingImages = 0;
  for (const url of imageUrls) {
    const image = await loadImage(ctx, url);
    if (image) images.set(url, image);
    else missingImages++;
  }
  const cover = coverUrl ? await loadImage(ctx, coverUrl) : undefined;

  const outDir = resolve(ctx.options.outDir);
  const path = join(
    outDir,
    volumeFileName(position, volume.title, store.bookId, volume.volumeId),
  );
  const fingerprint = sha256(
    JSON.stringify({
      chapters,
      cover: coverUrl ? store.image(coverUrl) : undefined,
      images: imageUrls.map((url) => store.image(url)),
      info: {
        author: info.author,
        description: info.description,
        tags: info.tags,
        title: info.title,
      },
      render: RENDER_VERSION,
      volume: { position, title: volume.title, url: volume.url },
    }),
  );

  const result: Omit<VolumeResult, "status"> = {
    chapters: chapters.length,
    images: images.size,
    missingImages,
    pages: pageTotal,
    path,
    position,
    title: volume.title,
    volumeId: volume.volumeId,
  };

  const previous = store.output(volume.volumeId);
  if (
    !ctx.options.force &&
    previous?.fingerprint === fingerprint &&
    previous.path === path &&
    (await exists(path))
  ) {
    ctx.session.log.info(`unchanged: ${path}`);
    return { ...result, status: "unchanged" };
  }

  const epub = buildVolumeEpub({
    book: info,
    chapters,
    cover,
    images,
    modified: new Date(),
    volume: {
      position,
      title: volume.title,
      url: volume.url,
      volumeId: volume.volumeId,
    },
  });
  await writeFileAtomic(path, epub);
  store.setOutput(volume.volumeId, fingerprint, path);
  await store.save();
  ctx.session.log.info(`wrote ${path}`);
  return { ...result, status: "written" };
}

async function loadImage(
  ctx: Context,
  url: string,
): Promise<EpubImage | undefined> {
  const record = ctx.store.image(url);
  if (record?.status !== "ok") return undefined;
  const extension = /\.[a-z0-9]+$/.exec(record.file)?.[0] ?? "";
  return {
    data: await ctx.store.readImage(record.file),
    extension,
    mediaType: record.mediaType,
  };
}

function requireVolume(ctx: Context, index: number): VolumeRef {
  const volume = ctx.store.catalog?.volumes[index];
  if (!volume)
    throw new SiteFormatError(
      `volume ${index + 1} is missing from the catalog`,
    );
  return volume;
}

async function updateVolume(
  ctx: Context,
  index: number,
  volume: VolumeRef,
): Promise<VolumeRef> {
  const catalog = ctx.store.catalog;
  if (!catalog) return volume;
  ctx.store.setCatalog({
    ...catalog,
    volumes: catalog.volumes.map((item, i) => (i === index ? volume : item)),
  });
  await ctx.store.save();
  return volume;
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (isNotFound(error)) return false;
    throw error;
  }
}
