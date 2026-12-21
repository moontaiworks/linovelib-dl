import type { AnyNode } from "domhandler";

import * as cheerio from "cheerio";

import type { Catalog, ChapterRef, VolumeRef } from "../model.ts";

import { SiteFormatError } from "../errors.ts";
import { normalizeText } from "./text.ts";
import { chapterIdFromUrl, isNavigableHref, volumeIdFromUrl } from "./urls.ts";

/**
 * Parses the catalog page (`/novel/<bookId>/catalog`): one `.catalog-volume`
 * per volume, whose `.chapter-bar` link points to the volume page and whose
 * `.jsChapter` items are the chapters. Some chapter links are
 * `javascript:cid(...)` placeholders; they are returned as `unresolved` and
 * filled in from the volume page.
 */
export function parseCatalog(
  html: string,
  pageUrl: string,
  bookId: string,
): Catalog {
  const $ = cheerio.load(html);
  const volumes: VolumeRef[] = [];

  for (const element of $(".catalog-volume").toArray()) {
    const volume = $(element);
    const headerLink = volume.find(".chapter-bar a").first();
    const href = headerLink.attr("href");
    if (!href || !isNavigableHref(href)) {
      continue;
    }

    const url = new URL(href, pageUrl).href;
    const volumeId = volumeIdFromUrl(url);
    if (!volumeId) {
      continue;
    }

    const cover = volume.find(".volume-cover-img img").first();
    const coverHref = cover.attr("data-src") ?? cover.attr("src");
    const ref: VolumeRef = {
      chapters: parseChapterItems(
        $,
        volume.find(".jsChapter").toArray(),
        pageUrl,
      ),
      title: normalizeText(
        headerLink.find("h3").first().text() || headerLink.text(),
      ),
      url,
      volumeId,
    };
    if (coverHref) {
      ref.coverUrl = new URL(coverHref, pageUrl).href;
    }
    volumes.push(ref);
  }

  if (volumes.length === 0) {
    throw new SiteFormatError(`the catalog page has no volumes: ${pageUrl}`, {
      hint: "The site may have changed its catalog layout.",
    });
  }

  return { bookId, volumes };
}

/** Parses a volume page (`/novel/<bookId>/vol_<volumeId>.html`), which lists every chapter link. */
export function parseVolumePage(html: string, pageUrl: string): ChapterRef[] {
  const $ = cheerio.load(html);
  return parseChapterItems($, $(".jsChapter").toArray(), pageUrl);
}

function parseChapterItems(
  $: cheerio.CheerioAPI,
  items: AnyNode[],
  baseUrl: string,
): ChapterRef[] {
  const chapters: ChapterRef[] = [];

  for (const item of items) {
    const link = $(item).children("a").first();
    const href = link.attr("href");
    if (href === undefined) {
      continue;
    }

    const titleNode = link.find(".chapter-index, .chapter-title").first();
    const title = normalizeText(
      titleNode.length > 0 ? titleNode.text() : link.text(),
    );

    if (!isNavigableHref(href)) {
      chapters.push({ kind: "unresolved", rawHref: href, title });
      continue;
    }

    const url = new URL(href, baseUrl).href;
    const chapterId = chapterIdFromUrl(url);
    if (!chapterId) {
      chapters.push({ kind: "unresolved", rawHref: href, title });
      continue;
    }

    chapters.push({ chapterId, kind: "resolved", title, url });
  }

  return chapters;
}
