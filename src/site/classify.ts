import * as cheerio from "cheerio";

import { normalizeText } from "./text.ts";

/**
 * What a response from the site turned out to be:
 *
 * - `ok`: the full page.
 * - `truncated`: a chapter page cut down because requests came too often.
 * - `degraded`: a "content failed to load" page; worth retrying.
 * - `unsupportedClient`: the site refuses to serve this client (cookie or
 *   User-Agent); retrying will not help.
 * - `notFound`: the page does not exist.
 * - `challenge`: a human verification page; never solved automatically.
 */
export type PageKind =
  | "challenge"
  | "degraded"
  | "notFound"
  | "ok"
  | "truncated"
  | "unsupportedClient";

export interface SiteResponse {
  body: string;
  headers: Headers;
  status: number;
}

export function classifyResponse(
  response: SiteResponse,
  pageType: "chapter" | "other",
): PageKind {
  if (isChallenge(response)) return "challenge";
  if (response.status === 404 || response.status === 410) return "notFound";
  if (response.body.includes("暫不支持電腦端閱讀")) return "unsupportedClient";
  if (response.body.includes("內容加載失敗")) return "degraded";
  if (pageType === "chapter" && isTruncatedChapterHtml(response.body))
    return "truncated";
  return "ok";
}

/**
 * Detects the cut-down chapter page the site serves with HTTP 200 when it is
 * requested too often. A full page puts every line in its own `<p>` (blank
 * lines are `<br>` siblings between them); the truncated variant has exactly
 * one `<p>` with text, holding about 1000 characters separated by `<br>`, and
 * no illustrations.
 */
export function isTruncatedChapterHtml(html: string): boolean {
  const $ = cheerio.load(html);
  const content = $("#acontent").first();
  if (content.length === 0) {
    return false;
  }

  const paragraphs = content
    .find("p")
    .toArray()
    .filter((paragraph) => normalizeText($(paragraph).text()) !== "");
  const only = paragraphs[0];
  return (
    paragraphs.length === 1 &&
    only !== undefined &&
    $(only).find("br").length > 0
  );
}

function isChallenge(response: SiteResponse): boolean {
  if (response.headers.get("cf-mitigated")?.toLowerCase() === "challenge") {
    return true;
  }
  // The site's own page asks for a 4-character captcha, with HTTP 200, in place
  // of a chapter page.
  if (/<input\b[^>]*\bname=["']search_challenge["']/i.test(response.body)) {
    return true;
  }
  if (
    response.status !== 403 &&
    response.status !== 503 &&
    response.status !== 429
  ) {
    return false;
  }
  return /challenge-platform|cf-chl-|cf_chl_|Just a moment\.\.\./i.test(
    response.body,
  );
}
