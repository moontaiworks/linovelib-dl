import type { AnyNode } from "domhandler";

import * as cheerio from "cheerio";
import { isTag } from "domhandler";

import type { ChapterPage, ContentBlock } from "../model.ts";
import type { ReaderRules } from "./reader-rules.ts";

import { SiteFormatError } from "../errors.ts";
import { restoreOrder } from "./paragraph-order.ts";
import { normalizeText } from "./text.ts";
import { chapterIdFromUrl, pageNumberFromUrl } from "./urls.ts";

/** `var ReadParams = {...}` from a chapter page. */
export type ReadParams = Record<string, string>;

interface RawNode {
  blocks: ContentBlock[];
  /** Whether the site's reader script counts this node in its shuffle. */
  shuffled: boolean;
}

/**
 * Parses a full chapter page and restores the paragraph order. Call
 * {@link classifyChapterHtml} first; this throws on truncated or degraded pages.
 */
export function parseChapterPage(
  html: string,
  pageUrl: string,
  rules: ReaderRules,
): ChapterPage {
  const $ = cheerio.load(html);
  const params = parseReadParams(html);
  const chapterId = params.chapterid;
  if (!chapterId || !/^\d+$/.test(chapterId)) {
    throw new SiteFormatError(`the chapter page has no chapter id: ${pageUrl}`);
  }

  const content = $("#acontent").first();
  if (content.length === 0) {
    throw new SiteFormatError(`the chapter page has no #acontent: ${pageUrl}`);
  }

  const nodes = content
    .contents()
    .toArray()
    .map((node) => toRawNode($, node, pageUrl))
    .filter((node): node is RawNode => node !== undefined);
  const restored = restoreOrder(
    nodes,
    (node) => node.shuffled,
    chapterId,
    rules,
  );

  const page: ChapterPage = {
    blocks: tidyBlocks(restored.flatMap((node) => node.blocks)),
    chapterId,
    chapterTitle:
      normalizeText($("#atitle").first().text()) || (params.chaptername ?? ""),
    pageNumber: Number(params.page) || pageNumberFromUrl(pageUrl),
    url: pageUrl,
  };

  const nextUrl = params.url_next
    ? new URL(params.url_next, pageUrl).href
    : undefined;
  const indexUrl = params.url_index
    ? new URL(params.url_index, pageUrl).href
    : undefined;
  if (nextUrl && nextUrl !== indexUrl && chapterIdFromUrl(nextUrl)) {
    page.nextUrl = nextUrl;
  }
  if (params.articlename) page.bookTitle = normalizeText(params.articlename);
  if (params.author) page.author = normalizeText(params.author);
  if (params.url_image) page.coverUrl = new URL(params.url_image, pageUrl).href;

  return page;
}

/** Reads the `ReadParams` object literal without evaluating any script. */
export function parseReadParams(html: string): ReadParams {
  const body = /var\s+ReadParams\s*=\s*\{([\s\S]*?)\}\s*;?\s*<\/script>/i.exec(
    html,
  )?.[1];
  if (body === undefined) {
    throw new SiteFormatError("the chapter page has no ReadParams");
  }

  const params: ReadParams = {};
  const pair =
    /([A-Za-z_]\w*)\s*:\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)')/g;
  for (const match of body.matchAll(pair)) {
    const key = match[1];
    if (key)
      params[key] = decodeEntities(unescapeJs(match[2] ?? match[3] ?? ""));
  }
  return params;
}

/**
 * The site counts a `<p>` as shuffled when its innerHTML is non-empty after
 * removing whitespace, so markup-only paragraphs (`<p>&nbsp;</p>`,
 * `<p><br></p>`) take part in the shuffle even though they carry no text.
 */
function toRawNode(
  $: cheerio.CheerioAPI,
  node: AnyNode,
  pageUrl: string,
): RawNode | undefined {
  if (!isTag(node)) {
    return undefined;
  }

  const element = $(node);
  const tag = node.name.toLowerCase();

  if (tag === "br") {
    return { blocks: [{ kind: "break" }], shuffled: false };
  }
  if (tag === "img") {
    const block = imageBlock(
      element.attr("data-src") ?? element.attr("src"),
      pageUrl,
    );
    return { blocks: block ? [block] : [], shuffled: false };
  }
  if (tag !== "p" && tag !== "center" && tag !== "div") {
    return undefined;
  }
  if (tag === "div" && element.find("img").length === 0) {
    // Containers such as `.cgo` hold scripts and ads, not text.
    return undefined;
  }

  const shuffled =
    tag === "p" && (element.html() ?? "").replace(/\s+/g, "").length > 0;
  const blocks: ContentBlock[] = [];
  const images = element.find("img").toArray();
  for (const image of images) {
    const block = imageBlock(
      $(image).attr("data-src") ?? $(image).attr("src"),
      pageUrl,
    );
    if (block) blocks.push(block);
  }

  element.find("img, script, style").remove();
  const text = normalizeText(element.text());
  if (text) {
    blocks.unshift(
      tag === "center"
        ? { align: "center", kind: "paragraph", text }
        : { kind: "paragraph", text },
    );
  } else if (images.length === 0) {
    blocks.push({ kind: "break" });
  }

  return { blocks, shuffled };
}

function imageBlock(
  src: string | undefined,
  pageUrl: string,
): ContentBlock | undefined {
  const value = src?.trim();
  return value
    ? { kind: "image", url: new URL(value, pageUrl).href }
    : undefined;
}

/** Drops leading and trailing breaks and collapses runs of breaks into one. */
function tidyBlocks(blocks: ContentBlock[]): ContentBlock[] {
  const result: ContentBlock[] = [];
  for (const block of blocks) {
    if (
      block.kind === "break" &&
      (result.length === 0 || result.at(-1)?.kind === "break")
    ) {
      continue;
    }
    result.push(block);
  }
  while (result.at(-1)?.kind === "break") result.pop();
  return result;
}

function unescapeJs(value: string): string {
  return value.replace(/\\(u[0-9a-fA-F]{4}|.)/g, (_match, escape: string) =>
    escape.length === 5
      ? String.fromCharCode(Number.parseInt(escape.slice(1), 16))
      : escape,
  );
}

function decodeEntities(value: string): string {
  return cheerio
    .load(`<i>${value.replace(/</g, "&lt;")}</i>`)("i")
    .text();
}
