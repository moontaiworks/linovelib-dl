import type { Logger } from "../logger.ts";
import type { Catalog, ChapterPage, ChapterRef, VolumeRef } from "../model.ts";
import type { ReaderRules } from "../site/reader-rules.ts";
import type { MachineStore } from "../store/machine-store.ts";
import type {
  Transport,
  TransportResponse,
  Verdict,
} from "../transport/transport.ts";

import { RequestError, SiteFormatError, SiteRefusedError } from "../errors.ts";
import { parseBookInfo } from "../site/book-info.ts";
import { parseCatalog, parseVolumePage } from "../site/catalog.ts";
import { parseChapterPage } from "../site/chapter-page.ts";
import { classifyResponse } from "../site/classify.ts";
import {
  findReaderScriptUrls,
  parseReaderRules,
  READER_RULES_MARKER,
  ReaderRulesError,
} from "../site/reader-rules.ts";
import {
  bookInfoUrl,
  catalogUrl,
  IMAGE_REFERER,
  READER_COOKIE,
  SITE_ORIGIN,
} from "../site/urls.ts";
import { defaultInspect } from "../transport/transport.ts";

export interface FetchedImage {
  data: Uint8Array;
  extension: string;
  mediaType: string;
}

/** Called with the raw HTML of a page that could not be parsed; returns where it was saved. */
export type SaveDebugPage = (
  name: string,
  html: string,
) => Promise<string | undefined>;

/**
 * Fetches tw.linovelib.com pages through the {@link Transport} and turns them
 * into model types with the site parsers. Knows which responses are
 * throttling, which are worth retrying and which mean the site refused us.
 */
export class SiteClient {
  private readonly log: Logger;
  private readonly machine: MachineStore;
  private readonly origin: string;
  private readonly rulesByScript = new Map<
    string,
    Promise<ReaderRules | undefined>
  >();
  private readonly transport: Transport;

  constructor(
    transport: Transport,
    machine: MachineStore,
    log: Logger,
    origin = SITE_ORIGIN,
  ) {
    this.transport = transport;
    this.machine = machine;
    this.log = log;
    this.origin = origin;
  }

  /** Book metadata from the info page; `undefined` when the page could not be read. */
  async fetchBookInfo(
    bookId: string,
  ): Promise<ReturnType<typeof parseBookInfo> | undefined> {
    const url = bookInfoUrl(bookId, this.origin);
    try {
      const response = await this.getPage(url, "other");
      return parseBookInfo(response.body, response.url, bookId);
    } catch (error) {
      if (error instanceof SiteRefusedError) throw error;
      this.log.warn(
        `could not read the book info page (${describe(error)}); using chapter pages instead`,
      );
      return undefined;
    }
  }

  async fetchCatalog(bookId: string): Promise<Catalog> {
    const url = catalogUrl(bookId, this.origin);
    const response = await this.getPage(url, "other");
    return parseCatalog(response.body, response.url, bookId);
  }

  /**
   * Fetches one chapter page and restores its paragraph order.
   * `saveDebugPage` keeps the raw HTML when parsing fails.
   */
  async fetchChapterPage(
    url: string,
    saveDebugPage?: SaveDebugPage,
  ): Promise<ChapterPage> {
    const response = await this.getPage(url, "chapter");
    try {
      const rules = await this.readerRules(response.body, response.url);
      return parseChapterPage(response.body, url, rules);
    } catch (error) {
      if (error instanceof SiteFormatError && saveDebugPage) {
        const path = await saveDebugPage(
          `chapter-${new URL(url).pathname.split("/").pop() ?? "page"}`,
          response.body,
        );
        if (path)
          this.log.warn(`saved the page that could not be read to ${path}`);
      }
      throw error;
    }
  }

  async fetchImage(url: string): Promise<FetchedImage> {
    const response = await this.transport.getBinary(url, {
      headers: {
        accept: "image/avif,image/webp,image/png,image/jpeg,image/*;q=0.8",
        referer: IMAGE_REFERER,
      },
      inspect: (result) => {
        const verdict = defaultInspect(result);
        if (verdict.type !== "ok") return verdict;
        return sniffImage(result.body)
          ? verdict
          : { reason: "the response is not an image", type: "retry" };
      },
    });
    const sniffed = sniffImage(response.body);
    if (!sniffed) {
      throw new RequestError(url, `not an image: ${url}`);
    }
    return { data: response.body, ...sniffed };
  }

  /** Fills in `javascript:` chapter links from the volume page. */
  async fetchVolumeChapters(volume: VolumeRef): Promise<ChapterRef[]> {
    const response = await this.getPage(volume.url, "other");
    return parseVolumePage(response.body, response.url);
  }

  private async getPage(
    url: string,
    pageType: "chapter" | "other",
  ): Promise<TransportResponse<string>> {
    return this.transport.getText(url, {
      headers: {
        accept: "text/html,application/xhtml+xml",
        cookie: READER_COOKIE,
      },
      inspect: (response) => inspectPage(response, pageType),
    });
  }

  private async readerRules(
    html: string,
    pageUrl: string,
  ): Promise<ReaderRules> {
    const candidates = findReaderScriptUrls(html, pageUrl);
    for (const url of candidates) {
      let pending = this.rulesByScript.get(url);
      if (!pending) {
        pending = this.loadRulesFromScript(url);
        this.rulesByScript.set(url, pending);
      }
      const rules = await pending;
      if (rules) return rules;
    }
    throw new ReaderRulesError(
      `no reader script with ${READER_RULES_MARKER} is referenced by ${pageUrl}` +
        (candidates.length > 0 ? ` (checked ${candidates.join(", ")})` : ""),
    );
  }

  private async loadRulesFromScript(
    url: string,
  ): Promise<ReaderRules | undefined> {
    let script: string;
    try {
      script = (
        await this.transport.getText(url, { headers: { accept: "*/*" } })
      ).body;
    } catch (error) {
      this.log.debug(`could not fetch script ${url}: ${describe(error)}`);
      return undefined;
    }
    if (!script.includes(READER_RULES_MARKER)) {
      return undefined;
    }

    const cached = this.machine.readerRules(script);
    if (cached) return cached;

    const rules = parseReaderRules(script);
    await this.machine.rememberReaderRules(url, script, rules);
    this.log.debug(`read paragraph order rules from ${url}`);
    return rules;
  }
}

export function inspectPage(
  response: TransportResponse<string>,
  pageType: "chapter" | "other",
): Verdict {
  const kind = classifyResponse(response, pageType);
  switch (kind) {
    case "challenge":
      return {
        error: new SiteRefusedError(
          `the site answered with a human verification page (${response.url})`,
          {
            hint: "This tool does not solve verification pages. Try again later, or from another network.",
          },
        ),
        type: "fail",
      };
    case "degraded":
      return {
        reason: "the site said the content failed to load",
        type: "retry",
      };
    case "notFound":
      return {
        error: new RequestError(response.url, `not found: ${response.url}`, {
          status: response.status,
        }),
        type: "fail",
      };
    case "ok":
      return defaultInspect(response);
    case "truncated":
      return { type: "throttled" };
    case "unsupportedClient":
      return {
        error: new SiteRefusedError(
          `the site refused to serve this client (${response.url})`,
          {
            hint: "The site checks the reader cookie and the User-Agent; try --user-agent with a mobile browser's.",
          },
        ),
        type: "fail",
      };
  }
}

/** Recognises common image formats by their magic bytes. */
export function sniffImage(
  data: Uint8Array,
): undefined | { extension: string; mediaType: string } {
  const starts = (bytes: number[], offset = 0): boolean =>
    bytes.every((byte, index) => data[offset + index] === byte);

  if (starts([0xff, 0xd8, 0xff]))
    return { extension: ".jpg", mediaType: "image/jpeg" };
  if (starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    return { extension: ".png", mediaType: "image/png" };
  if (starts([0x47, 0x49, 0x46, 0x38]))
    return { extension: ".gif", mediaType: "image/gif" };
  if (starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8)) {
    return { extension: ".webp", mediaType: "image/webp" };
  }
  return undefined;
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
