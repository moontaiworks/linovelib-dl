import {
  isDegradedReaderPage,
  isTruncatedReaderPage,
  parseChapterPage,
  TruncatedReaderPageError,
} from "./page.js";
import { DEFAULT_REQUEST_INTERVAL_MS } from "./http.js";
import { createReaderRulesLoader } from "./reader-rules.js";
import { ChapterPage, FetchHtml, TruncatedPageRetryOptions, WalkPagesOptions } from "./types.js";

/**
 * Waits before each re-fetch of a truncated page; its length caps the retries.
 * Kept short on purpose: once the site starts serving truncated pages it keeps
 * doing so for a long time (more than an hour was observed), so a retry only
 * helps when the page was cut off by a momentary block.
 */
export const DEFAULT_TRUNCATED_PAGE_RETRY_DELAYS_MS = [10_000, 30_000];

export async function* walkPagesFrom(
  startUrl: string,
  options: WalkPagesOptions,
): AsyncGenerator<ChapterPage> {
  const maxPages = options.maxPages ?? Number.POSITIVE_INFINITY;
  const visited = new Set<string>();
  const loadReaderRules = options.loadReaderRules ?? createReaderRulesLoader(options.fetchHtml);
  let currentUrl: string | null = startUrl;

  for (let count = 0; currentUrl && count < maxPages; count++) {
    if (visited.has(currentUrl)) {
      throw new Error(`detected chapter navigation loop at ${currentUrl}`);
    }

    visited.add(currentUrl);
    const html = await fetchUntruncatedHtml(
      currentUrl,
      options.fetchHtml,
      options.truncatedPageRetry,
      options.requestIntervalMs,
    );

    if (isDegradedReaderPage(html)) {
      throw new Error(`degraded reader page: ${currentUrl}`);
    }

    const rules = await loadReaderRules(html, currentUrl);
    const page = parseChapterPage(html, currentUrl, rules);
    yield page;

    if (options.shouldContinue && !options.shouldContinue(page)) {
      return;
    }

    currentUrl = page.nextUrl;
  }
}

export function shouldContinueChapter(
  chapterId: string,
): (page: ChapterPage) => boolean {
  return (page) => {
    if (page.readParams.chapterid !== chapterId) {
      return false;
    }

    if (page.nextUrl && page.indexUrl && page.nextUrl === page.indexUrl) {
      return false;
    }

    return page.nextLinkLabel !== "下一章";
  };
}

async function fetchUntruncatedHtml(
  url: string,
  fetchHtml: FetchHtml,
  retry: TruncatedPageRetryOptions = {},
  requestIntervalMs = DEFAULT_REQUEST_INTERVAL_MS,
): Promise<string> {
  const delaysMs = retry.delaysMs ?? DEFAULT_TRUNCATED_PAGE_RETRY_DELAYS_MS;
  const sleep = retry.sleep ?? defaultSleep;
  const log = retry.log ?? ((message: string) => process.stderr.write(`${message}\n`));

  for (let attempt = 0; ; attempt++) {
    const html = await fetchHtml(url);
    if (typeof html !== "string") {
      throw new Error(`fetchHtml did not return HTML for ${url}`);
    }

    if (isDegradedReaderPage(html) || !isTruncatedReaderPage(html)) {
      return html;
    }

    const delayMs = delaysMs[attempt];
    if (delayMs === undefined) {
      throw new TruncatedReaderPageError(
        url,
        `the site returned a truncated page for ${url} ` +
          `(still truncated after ${delaysMs.length} retries), ` +
          "most likely because it limits requests that come too often. " +
          "The limit can last for more than ten minutes, so wait a while before running again, " +
          `and use a longer interval than the current ${requestIntervalMs} ms, ` +
          `e.g. --request-interval-ms ${suggestRequestIntervalMs(requestIntervalMs)} or more`,
      );
    }

    log(
      `the site returned a truncated page for ${url}; ` +
        `waiting ${formatSeconds(delayMs)} before retry ${attempt + 1}/${delaysMs.length}`,
    );
    await sleep(delayMs);
  }
}

/** At least twice the current interval, and never below one second. */
export function suggestRequestIntervalMs(currentMs: number): number {
  return Math.max(currentMs * 2, 1000);
}

function formatSeconds(ms: number): string {
  return `${Number((ms / 1000).toFixed(1))}s`;
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
