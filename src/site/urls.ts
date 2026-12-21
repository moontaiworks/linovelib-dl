import { UsageError } from "../errors.ts";

/** Origin of the only supported site. */
export const SITE_ORIGIN = "https://tw.linovelib.com";

/** Referer the image host expects; without it images are refused. */
export const IMAGE_REFERER = `${SITE_ORIGIN}/`;

/** Cookie that makes chapter pages render the full text. */
export const READER_COOKIE = "night=0";

const BOOK_ID = /^\d+$/;
const BOOK_PATH = /^\/novel\/(\d+)(?:\.html|\/|$)/;

/**
 * Accepts a book id (`2848`) or any tw.linovelib.com URL under
 * `/novel/<bookId>` and returns the book id.
 */
export function parseBookId(input: string): string {
  const value = input.trim();
  if (BOOK_ID.test(value)) {
    return value;
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new UsageError(`not a book id or URL: ${input}`, {
      hint: "Pass the number in the book's URL, e.g. 2848 for https://tw.linovelib.com/novel/2848.html",
    });
  }

  if (url.origin !== SITE_ORIGIN) {
    throw new UsageError(`only ${SITE_ORIGIN} is supported, got ${url.origin}`);
  }

  const bookId = BOOK_PATH.exec(url.pathname)?.[1];
  if (!bookId) {
    throw new UsageError(`the URL does not point to a book: ${input}`);
  }
  return bookId;
}

export function bookInfoUrl(bookId: string, origin = SITE_ORIGIN): string {
  return new URL(`/novel/${bookId}.html`, origin).href;
}

export function catalogUrl(bookId: string, origin = SITE_ORIGIN): string {
  return new URL(`/novel/${bookId}/catalog`, origin).href;
}

/** Returns the chapter id of a chapter page URL (`/novel/1/23.html`, `/novel/1/23_2.html`). */
export function chapterIdFromUrl(url: string): string | undefined {
  return /\/novel\/\d+\/(\d+)(?:_\d+)?\.html$/.exec(new URL(url).pathname)?.[1];
}

/** Returns the 1-based page number of a chapter page URL. */
export function pageNumberFromUrl(url: string): number {
  const page = /\/novel\/\d+\/\d+_(\d+)\.html$/.exec(
    new URL(url).pathname,
  )?.[1];
  return page ? Number(page) : 1;
}

/** Returns the volume id of a volume page URL (`/novel/1/vol_22.html`). */
export function volumeIdFromUrl(url: string): string | undefined {
  return /\/novel\/\d+\/vol_(\d+)\.html$/.exec(new URL(url).pathname)?.[1];
}

/** Whether a `javascript:` or other non-navigable href stands in for a link. */
export function isNavigableHref(href: string): boolean {
  return href.startsWith("/") || /^https?:\/\//i.test(href);
}
