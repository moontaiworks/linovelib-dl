import type { ReaderRules } from "../../src/site/reader-rules.ts";

import { createParagraphOrder } from "../../src/site/paragraph-order.ts";
import { LIVE_RULES } from "./fixtures.ts";

export const ORIGIN = "https://tw.linovelib.com";
export const IMAGE_ORIGIN = "https://img3.readpai.com";
export const READER_SCRIPT_PATH = "/themes/zhmb/js/ekx58hr4e3.js";

export interface FakePage {
  /** Image numbers shown on this page, after its paragraphs. */
  images?: number[];
  paragraphs: number;
}

export interface FakeChapter {
  id: string;
  pages: FakePage[];
  /** Show the catalog link as `javascript:cid(...)`. */
  unresolvedInCatalog?: boolean;
  /** Also hide the link on the volume page. */
  unresolvedOnVolumePage?: boolean;
}

export interface FakeVolume {
  chapters: FakeChapter[];
  id: string;
}

export interface FakeBook {
  bookId: string;
  volumes: FakeVolume[];
}

type Override = (url: URL) => Response | undefined;

/**
 * A simulated tw.linovelib.com built from the real page structure, serving
 * paragraphs in the shuffled order the real site uses. Text is generated
 * (`C<chapter> P<page> L<line>`), never taken from a novel.
 */
export class FakeSite {
  readonly book: FakeBook;
  readonly requests: string[] = [];
  private readonly overrides: Override[] = [];
  private readonly readerScript: string;
  private readonly rules: ReaderRules;

  constructor(
    book: FakeBook,
    readerScript: string,
    rules: ReaderRules = LIVE_RULES,
  ) {
    this.book = book;
    this.readerScript = readerScript;
    this.rules = rules;
  }

  /** `fetch` for the downloader. */
  readonly fetch: typeof fetch = (input) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
    );
    this.requests.push(url.href);
    for (const override of this.overrides) {
      const response = override(url);
      if (response) return Promise.resolve(withUrl(response, url.href));
    }
    return Promise.resolve(withUrl(this.route(url), url.href));
  };

  /** The normal response for a path, ignoring overrides. */
  fetchSync(path: string): Response {
    return this.route(new URL(path, ORIGIN));
  }

  /** Lines a reader sees for a chapter, in order (for assertions). */
  expectedText(chapterId: string): string[] {
    const chapter = this.chapter(chapterId);
    return chapter.pages.flatMap((page, index) =>
      readingOrder(chapterId, index + 1, page.paragraphs),
    );
  }

  /** Serves `make(url)` instead of the normal page while `make` returns a response. */
  override(override: Override): void {
    this.overrides.push(override);
  }

  /** Answers the next `times` requests to `path` with a truncated chapter page. */
  truncate(path: string, times: number): void {
    let left = times;
    this.override((url) => {
      if (url.pathname !== path || left <= 0) return undefined;
      left--;
      return html(truncatedChapterHtml(this.book.bookId));
    });
  }

  private chapter(chapterId: string): FakeChapter {
    for (const volume of this.book.volumes) {
      const found = volume.chapters.find((chapter) => chapter.id === chapterId);
      if (found) return found;
    }
    throw new Error(`no chapter ${chapterId}`);
  }

  private chapterPage(chapterId: string, pageNumber: number): Response {
    const chapter = this.chapter(chapterId);
    const page = chapter.pages[pageNumber - 1];
    if (!page) return notFound();

    const all = this.book.volumes.flatMap((volume) => volume.chapters);
    const index = all.findIndex((item) => item.id === chapterId);
    const bookId = this.book.bookId;
    const next =
      pageNumber < chapter.pages.length
        ? `/novel/${bookId}/${chapterId}_${pageNumber + 1}.html`
        : all[index + 1]
          ? `/novel/${bookId}/${all[index + 1]?.id}.html`
          : `/novel/${bookId}/catalog`;

    const reading = readingOrder(chapterId, pageNumber, page.paragraphs);
    const order = createParagraphOrder(reading.length, chapterId, this.rules);
    const served = order.map((position) => reading[position] as string);
    const images = (page.images ?? []).map(
      (image) =>
        `<br>\n<img src="${IMAGE_ORIGIN}/2/${bookId}/${chapterId}/${image}.jpg" class="imagecontent">\n<br>`,
    );

    return html(`<!DOCTYPE html><html lang="zh-Hant"><head>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<title>Test Book Chapter ${chapterId}_Site</title>
<script src="${ORIGIN}/themes/zhmb/js/jquery-3.3.1.js"></script>
<script src="${ORIGIN}/scripts/common.js?v505a3"></script>
</head>
<body id="aread">
<script type="text/javascript">var ReadParams={url_previous:'/novel/${bookId}/catalog',url_next:'${next}',url_index:'/novel/${bookId}/catalog',url_articleinfo:'/novel/${bookId}/vol_1.html',url_image:'${ORIGIN}/files/article/image/2/${bookId}/${bookId}s.jpg',url_home:'${ORIGIN}/',articleid:'${bookId}',articlename:'Test Book',subid:'/2',author:'Test Author',chapterid:'${chapterId}',page:'${pageNumber}',chaptername:'Chapter ${chapterId}',chapterisvip:'0',userid:'0',readtime:'1797848115'}</script>
<div class="main"><div id="abox" class="abox"><div id="apage" class="apage"><div class="atitle">
<h1 id="atitle">Chapter ${chapterId}</h1><h3>Test Volume</h3></div>
<div id="acontent" class="acontent">
${served.map((line) => `<p>${line}</p>`).join("\n")}
${images.join("\n")}<div class="cgo"><script>zation();</script></div>
</div></div></div></div>
<div id="footlink" class="footlink"><a class="prevlink">上一章</a><a class="indexlink">目錄</a><a class="nextlink">下一頁</a></div>
<script type="text/javascript" src="${ORIGIN}/themes/zhmb/js/readtools.js?v0809b1"></script>
<script type="text/javascript" src="${ORIGIN}${READER_SCRIPT_PATH}"></script>
</body></html>`);
  }

  private route(url: URL): Response {
    const bookId = this.book.bookId;

    if (url.origin === IMAGE_ORIGIN) {
      return new Response(TINY_PNG, {
        headers: { "content-type": "image/png" },
      });
    }
    if (url.origin !== ORIGIN) return notFound();

    const path = url.pathname;
    if (path === READER_SCRIPT_PATH) return new Response(this.readerScript);
    if (path.endsWith(".js")) return new Response("/* other script */");
    if (path === `/novel/${bookId}.html`) return html(bookInfoHtml(bookId));
    if (path === `/novel/${bookId}/catalog`) return html(this.catalogHtml());

    const volume = /^\/novel\/\d+\/vol_(\d+)\.html$/.exec(path)?.[1];
    if (volume) return html(this.volumeHtml(volume));

    const chapter = /^\/novel\/\d+\/(\d+)(?:_(\d+))?\.html$/.exec(path);
    if (chapter?.[1])
      return this.chapterPage(chapter[1], Number(chapter[2] ?? 1));

    return notFound();
  }

  private catalogHtml(): string {
    const bookId = this.book.bookId;
    const volumes = this.book.volumes.map(
      (volume, index) => `<div class="catalog-volume">
<ul class="volume-chapters">
<li class="chapter-bar chapter-li"><a href="/novel/${bookId}/vol_${volume.id}.html"><h3>Test Book ${index + 1} Volume ${volume.id}</h3></a></li>
<li class="volume-cover chapter-li"><a href="/novel/${bookId}/vol_${volume.id}.html"><div class="volume-cover-img"><img class="lazyload" data-src="${IMAGE_ORIGIN}/cover/${bookId}/${volume.id}.jpg"></div></a></li>
${volume.chapters
  .map(
    (chapter, i) =>
      `<li class="chapter-li jsChapter"><a href="${
        chapter.unresolvedInCatalog
          ? `javascript:cid(${i})`
          : `/novel/${bookId}/${chapter.id}.html`
      }" class="chapter-li-a"><span class="chapter-index">Chapter ${chapter.id}</span></a></li>`,
  )
  .join("\n")}
</ul></div>`,
    );
    return `<!DOCTYPE html><html><head><title>Test Book catalog</title></head><body>${volumes.join("\n")}</body></html>`;
  }

  private volumeHtml(volumeId: string): string {
    const bookId = this.book.bookId;
    const volume = this.book.volumes.find((item) => item.id === volumeId);
    if (!volume) return "";
    return `<!DOCTYPE html><html><body><ul class="module-content">
${volume.chapters
  .map(
    (chapter, i) =>
      `<li class="chapter-li jsChapter"><a href="${
        chapter.unresolvedOnVolumePage
          ? `javascript:cid(${i})`
          : `/novel/${bookId}/${chapter.id}.html`
      }"><span class="chapter-title">Chapter ${chapter.id}</span></a></li>`,
  )
  .join("\n")}
</ul></body></html>`;
  }
}

/** The reading order of a generated page's paragraphs. */
export function readingOrder(
  chapterId: string,
  pageNumber: number,
  paragraphs: number,
): string[] {
  return Array.from(
    { length: paragraphs },
    (_, index) =>
      `C${chapterId} P${pageNumber} L${String(index + 1).padStart(3, "0")}`,
  );
}

export function bookInfoHtml(bookId: string): string {
  return `<!DOCTYPE html><html><head>
<meta property="og:title" content="Test Book">
<meta property="og:novel:book_name" content="Test Book">
<meta property="og:novel:author" content="Test Author">
<meta property="og:novel:category" content="Tag A">
<meta property="og:novel:status" content="連載中">
<meta property="og:image" content="${IMAGE_ORIGIN}/cover/${bookId}.jpg">
<meta property="og:description" content="Short description.">
</head><body>
<div class="book-dec"><p>Line one.<br>Line two.</p></div>
<div class="tag-small"><a href="/tag/a">Tag A</a><a href="/tag/b">Tag B</a></div>
</body></html>`;
}

export function truncatedChapterHtml(bookId: string): string {
  return `<!DOCTYPE html><html><body>
<script type="text/javascript">var ReadParams={url_next:'/novel/${bookId}/catalog',chapterid:'1',page:'1'}</script>
<div id="acontent" class="acontent"><p>Line 001<br>
Line 002<br>
Line 003</p></div></body></html>`;
}

/** A valid 1x1 PNG. */
export const TINY_PNG = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
    "base64",
  ),
);

function html(body: string): Response {
  return new Response(body, {
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function notFound(): Response {
  return new Response("not found", { status: 404 });
}

function withUrl(response: Response, url: string): Response {
  Object.defineProperty(response, "url", { value: url });
  return response;
}
