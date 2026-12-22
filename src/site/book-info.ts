import * as cheerio from "cheerio";

import type { BookInfo } from "../model.ts";

import { normalizeText } from "./text.ts";

/**
 * Parses the book info page (`/novel/<bookId>.html`). Every field except the
 * book id and URL is optional: the page is only used to enrich the metadata,
 * and anything missing is filled in from chapter pages (title, author, cover).
 *
 * The page carries Open Graph "novel" meta tags; the visible layout is used as
 * a fallback.
 */
export function parseBookInfo(
  html: string,
  pageUrl: string,
  bookId: string,
): Partial<BookInfo> & Pick<BookInfo, "bookId" | "tags" | "url"> {
  const $ = cheerio.load(html);
  const meta = (property: string): string | undefined => {
    const content = $(`meta[property="${property}"]`).attr("content");
    const value = content === undefined ? "" : normalizeText(content);
    return value || undefined;
  };
  const text = (selector: string): string | undefined => {
    const value = normalizeText($(selector).first().text());
    return value || undefined;
  };

  const info: Partial<BookInfo> & Pick<BookInfo, "bookId" | "tags" | "url"> = {
    bookId,
    tags: parseTags($),
    url: pageUrl,
  };

  const title =
    meta("og:novel:book_name") ?? meta("og:title") ?? text(".book-title");
  if (title) info.title = title;

  const author = meta("og:novel:author") ?? text(".authorname a");
  if (author) info.author = author;

  const description = parseDescription($) ?? meta("og:description");
  if (description) info.description = description;

  const cover = meta("og:image") ?? $("img.book-cover").first().attr("src");
  if (cover) info.coverUrl = new URL(cover, pageUrl).href;

  // `.book-status` is the "last updated" line, which names the newest chapter,
  // not the status.
  const status = meta("og:novel:status");
  if (status) {
    if (/完結|完本|已完/.test(status)) info.status = "completed";
    else if (/連載|连载/.test(status)) info.status = "ongoing";
  }

  return info;
}

function parseDescription($: cheerio.CheerioAPI): string | undefined {
  const node = $(".book-dec, .book-summary, #bookSummary").first();
  if (node.length === 0) {
    return undefined;
  }

  // The same box lists the book's other names and a "more" button.
  node.find("aside, .book-summary-more").remove();
  node.find("br").replaceWith("\n");
  const lines = node
    .text()
    .split("\n")
    .map((line) => normalizeText(line))
    .filter(Boolean);
  return lines.length > 0 ? lines.join("\n") : undefined;
}

function parseTags($: cheerio.CheerioAPI): string[] {
  const tags = new Set<string>();

  const category = $('meta[property="og:novel:category"]').attr("content");
  for (const value of (category ?? "").split(/[,，、]+/)) {
    const tag = normalizeText(value);
    if (tag) tags.add(tag);
  }

  for (const element of $(
    ".tag-small a, .book-label a, .tag-list a",
  ).toArray()) {
    const tag = normalizeText($(element).text());
    if (tag) tags.add(tag);
  }

  return [...tags];
}
