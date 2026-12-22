import { mkdir, readdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import type { BookInfo, Catalog, ChapterPage } from "../model.ts";
import type { ImageRecord, Manifest } from "./schema.ts";

import { StoreError } from "../errors.ts";
import {
  isNotFound,
  readJson,
  writeFileAtomic,
  writeJsonAtomic,
} from "./files.ts";
import { sha256 } from "./machine-store.ts";
import { manifestSchema, SCHEMA_VERSION, storedPageSchema } from "./schema.ts";

export type ChapterRecord = Manifest["chapters"][string];

/**
 * One book's working folder:
 *
 * ```
 * books/<bookId>/
 *   manifest.json             catalog, metadata, finished chapters, images, outputs
 *   pages/<chapterId>/<n>.json parsed pages, written as soon as they are fetched
 *   images/<sha256>.<ext>     images by content hash
 *   debug/                    raw pages that could not be parsed
 * ```
 *
 * Pages are their own files, so an interrupted run resumes from the last page
 * on disk even if the manifest was not saved yet.
 */
export class BookStore {
  readonly bookId: string;
  readonly dir: string;
  private dirty = false;
  private manifest: Manifest;
  private saving: Promise<void> = Promise.resolve();

  private constructor(dir: string, manifest: Manifest) {
    this.dir = dir;
    this.bookId = manifest.bookId;
    this.manifest = manifest;
  }

  get catalog(): Catalog | undefined {
    return this.manifest.catalog;
  }

  get info(): BookInfo | undefined {
    return this.manifest.info;
  }

  static async open(cacheDir: string, bookId: string): Promise<BookStore> {
    const dir = bookDir(cacheDir, bookId);
    const path = join(dir, "manifest.json");
    const raw = await readJson(path);
    if (raw === undefined) {
      return new BookStore(dir, emptyManifest(bookId));
    }

    const parsed = manifestSchema.safeParse(raw);
    if (!parsed.success || parsed.data.bookId !== bookId) {
      throw new StoreError(
        `the cache for book ${bookId} has an unknown format (${path})`,
        {
          hint: `Run \`linovelib-dl cache clean ${bookId}\` and download again.`,
        },
      );
    }
    return new BookStore(dir, parsed.data);
  }

  chapter(chapterId: string): ChapterRecord | undefined {
    return this.manifest.chapters[chapterId];
  }

  /** Marks a chapter as fully downloaded. */
  completeChapter(chapterId: string, record: ChapterRecord): void {
    this.manifest.chapters[chapterId] = record;
    this.dirty = true;
  }

  /** Forgets a chapter so the next run downloads it again. */
  forgetChapter(chapterId: string): void {
    if (chapterId in this.manifest.chapters) {
      delete this.manifest.chapters[chapterId];
      this.dirty = true;
    }
  }

  image(url: string): ImageRecord | undefined {
    return this.manifest.images[url];
  }

  imagePath(file: string): string {
    return join(this.dir, "images", file);
  }

  /** Source URLs of every image downloaded so far. */
  imageUrls(): string[] {
    return Object.entries(this.manifest.images).flatMap(([url, record]) =>
      record.status === "ok" ? [url] : [],
    );
  }

  /** Loads every stored page of a chapter, in page order. */
  async loadPages(chapterId: string): Promise<ChapterPage[]> {
    const dir = join(this.dir, "pages", chapterId);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (error) {
      if (isNotFound(error)) return [];
      throw error;
    }

    const numbers = names
      .map((name) => /^(\d+)\.json$/.exec(name)?.[1])
      .filter((value): value is string => value !== undefined)
      .map(Number)
      .sort((a, b) => a - b);

    const pages: ChapterPage[] = [];
    for (const [index, number] of numbers.entries()) {
      if (number !== index + 1) {
        // A gap means the pages were not written in order; drop the rest.
        break;
      }
      const raw = await readJson(join(dir, `${number}.json`));
      const parsed = storedPageSchema.safeParse(raw);
      if (!parsed.success) {
        break;
      }
      pages.push(parsed.data.page);
    }
    return pages;
  }

  output(volumeId: string): Manifest["outputs"][string] | undefined {
    return this.manifest.outputs[volumeId];
  }

  async readImage(file: string): Promise<Uint8Array> {
    return readFile(this.imagePath(file));
  }

  /** Writes the manifest if anything changed. Calls are serialized. */
  async save(): Promise<void> {
    this.saving = this.saving
      .catch(() => undefined)
      .then(async () => {
        if (!this.dirty) return;
        this.dirty = false;
        this.manifest.updatedAt = new Date().toISOString();
        try {
          await writeJsonAtomic(join(this.dir, "manifest.json"), this.manifest);
        } catch (error) {
          this.dirty = true;
          throw error;
        }
      });
    return this.saving;
  }

  async saveDebugPage(name: string, html: string): Promise<string> {
    const path = join(
      this.dir,
      "debug",
      `${new Date().toISOString().replace(/[:.]/g, "-")}-${name}.html`,
    );
    await mkdir(join(this.dir, "debug"), { recursive: true });
    await writeFile(path, html);
    return path;
  }

  async saveImage(
    url: string,
    data: Uint8Array,
    mediaType: string,
    extension: string,
  ): Promise<void> {
    const file = `${sha256(data)}${extension}`;
    const path = this.imagePath(file);
    if (!(await exists(path))) {
      await writeFileAtomic(path, data);
    }
    this.manifest.images[url] = { file, mediaType, status: "ok" };
    this.dirty = true;
  }

  async savePage(page: ChapterPage): Promise<void> {
    await writeJsonAtomic(
      join(this.dir, "pages", page.chapterId, `${page.pageNumber}.json`),
      {
        fetchedAt: new Date().toISOString(),
        page,
        schemaVersion: SCHEMA_VERSION,
      },
    );
  }

  setCatalog(catalog: Catalog): void {
    this.manifest.catalog = catalog;
    this.dirty = true;
  }

  setImageMissing(url: string, error: string): void {
    this.manifest.images[url] = { error, status: "missing" };
    this.dirty = true;
  }

  setInfo(info: BookInfo): void {
    this.manifest.info = info;
    this.dirty = true;
  }

  setOutput(volumeId: string, fingerprint: string, path: string): void {
    this.manifest.outputs[volumeId] = { fingerprint, path };
    this.dirty = true;
  }
}

export function bookDir(cacheDir: string, bookId: string): string {
  return join(cacheDir, "books", bookId);
}

function emptyManifest(bookId: string): Manifest {
  return {
    bookId,
    chapters: {},
    images: {},
    outputs: {},
    schemaVersion: SCHEMA_VERSION,
    updatedAt: new Date().toISOString(),
  };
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
