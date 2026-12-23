/**
 * Measures how fast a host can be asked before it starts limiting requests,
 * to set the defaults in src/transport/policies.ts. Run it on the machine the
 * defaults are for; it sends real requests.
 *
 *   node scripts/measure-pacing.ts <book> [startMs] [requestsPerStep] [options]
 *
 *   --host text|image   the host to measure (default: text)
 *   --cache-dir <dir>   reuse the catalog and image list of an earlier download
 *                       instead of asking the site for them; needed for the
 *                       image host
 *   --min <ms>          stop after this interval (default: 50)
 *
 * Asks for chapter pages, or for illustrations, at a fixed interval, shortening
 * the interval by 20% after each step of requests. Stops at the first response
 * that is not what was asked for: a truncated page, any HTTP error, a dropped
 * connection, or an image that differs from the cached copy. A limit that counts
 * requests over a time window can take minutes to show: confirm a candidate with
 * one long step (startMs and --min set to it, 200 requests or more).
 * Nothing is retried. Progress goes to stderr; stdout gets one JSON document
 * with the last interval that worked and the response that ended the run.
 */
import { parseArgs } from "node:util";

import type { Catalog } from "../src/model.ts";
import type {
  RequestOptions,
  TransportResponse,
} from "../src/transport/transport.ts";

import { RequestError } from "../src/errors.ts";
import { inspectPage, sniffImage } from "../src/pipeline/site-client.ts";
import { parseCatalog } from "../src/site/catalog.ts";
import {
  catalogUrl,
  IMAGE_REFERER,
  parseBookId,
  READER_COOKIE,
} from "../src/site/urls.ts";
import { BookStore } from "../src/store/book-store.ts";
import { sha256 } from "../src/store/machine-store.ts";
import { defaultSleep } from "../src/transport/host-pacer.ts";
import {
  DEFAULT_POLICIES,
  IMAGE_HOST,
  TEXT_HOST,
} from "../src/transport/policies.ts";
import { Transport } from "../src/transport/transport.ts";

export interface Step {
  intervalMs: number;
  requests: number;
  /** Requests per second actually reached; slow responses lower it. */
  requestsPerSecond: number;
}

export interface Measurement {
  limitedAtMs: null | number;
  /** The response that ended the run; `null` when `minMs` was reached. */
  limitedBy: null | string;
  lastSafeIntervalMs: null | number;
  steps: Step[];
}

export interface MeasureOptions {
  /** Stop once this interval has been measured. */
  minMs: number;
  now?: () => number;
  onStep?: (intervalMs: number) => void;
  /** Sends one request at the given pace; returns what was wrong with the answer. */
  request: (url: string, intervalMs: number) => Promise<string | undefined>;
  requestsPerStep: number;
  startMs: number;
  urls: string[];
}

/** Shortens the interval step by step until a request gets a bad answer. */
export async function measure(options: MeasureOptions): Promise<Measurement> {
  const now = options.now ?? Date.now;
  const steps: Step[] = [];
  let cursor = 0;
  let interval = options.startMs;
  let lastSafe: null | number = null;

  for (;;) {
    options.onStep?.(interval);
    const startedAt = now();
    for (let i = 0; i < options.requestsPerStep; i++) {
      const url = options.urls[cursor++ % options.urls.length] as string;
      const problem = await options.request(url, interval);
      if (problem !== undefined) {
        return {
          lastSafeIntervalMs: lastSafe,
          limitedAtMs: interval,
          limitedBy: `request ${i + 1} of the step: ${problem} (${url})`,
          steps,
        };
      }
    }
    const elapsed = Math.max(1, now() - startedAt);
    steps.push({
      intervalMs: interval,
      requests: options.requestsPerStep,
      requestsPerSecond:
        Math.round((options.requestsPerStep / elapsed) * 100_000) / 100,
    });
    lastSafe = interval;

    if (interval <= options.minMs) {
      return {
        lastSafeIntervalMs: lastSafe,
        limitedAtMs: null,
        limitedBy: null,
        steps,
      };
    }
    interval = Math.max(options.minMs, Math.round(interval * 0.8));
  }
}

/** What is wrong with a chapter page, or `undefined` when it is complete. */
export function chapterProblem(
  response: TransportResponse<string>,
): string | undefined {
  const verdict = inspectPage(response, "chapter");
  if (verdict.type === "ok") return undefined;
  const kind =
    verdict.type === "throttled"
      ? "truncated page or HTTP 429"
      : verdict.type === "retry"
        ? verdict.reason
        : verdict.error.message;
  return `${kind}; ${describeResponse(response, response.body)}`;
}

/** What is wrong with an image, or `undefined` when it is the expected file. */
export function imageProblem(
  response: TransportResponse<Uint8Array>,
  expectedSha256?: string,
): string | undefined {
  const kind =
    response.status !== 200
      ? "not served"
      : !sniffImage(response.body)
        ? "not an image"
        : expectedSha256 && sha256(response.body) !== expectedSha256
          ? "a different image than the cached copy"
          : undefined;
  return kind === undefined
    ? undefined
    : `${kind}; ${describeResponse(response, Buffer.from(response.body).toString("latin1"))}`;
}

/**
 * The stored images that are not volume covers. The image host limits
 * illustrations but not covers, so mixing them in would hide the limit.
 */
export function illustrationUrls(catalog: Catalog, stored: string[]): string[] {
  const covers = new Set(catalog.volumes.map((volume) => volume.coverUrl));
  return stored.filter((url) => !covers.has(url));
}

function describeResponse(
  response: TransportResponse<unknown>,
  body: string,
): string {
  const { headers, status } = response;
  const retryAfter = headers.get("retry-after");
  return [
    `HTTP ${status}`,
    headers.get("content-type") ?? "no content-type",
    `${body.length} characters`,
    ...(retryAfter ? [`retry-after ${retryAfter}`] : []),
  ].join(", ");
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      "cache-dir": { type: "string" },
      host: { default: "text", type: "string" },
      min: { default: "50", type: "string" },
    },
  });
  const [book, start = "1500", perStep = "20"] = positionals;
  if (
    !book ||
    !["image", "text"].includes(values.host) ||
    ![start, perStep, values.min].every((value) => /^[1-9]\d*$/.test(value))
  ) {
    process.stderr.write(
      "usage: node scripts/measure-pacing.ts <book> [startMs] [requestsPerStep]\n" +
        "         [--host text|image] [--cache-dir <dir>] [--min <ms>]\n",
    );
    process.exit(2);
  }

  const bookId = parseBookId(book);
  const transportAt = (fixedIntervalMs: number) =>
    new Transport({
      fixedIntervalMs,
      maxAttempts: 1,
      policies: DEFAULT_POLICIES,
    });
  const pageHeaders = {
    accept: "text/html,application/xhtml+xml",
    cookie: READER_COOKIE,
  };

  const store = values["cache-dir"]
    ? await BookStore.open(values["cache-dir"], bookId)
    : undefined;
  let catalog: Catalog | undefined = store?.catalog;
  if (!catalog) {
    const { body, url } = await transportAt(0).getText(catalogUrl(bookId), {
      headers: pageHeaders,
      inspect: (response) => inspectPage(response, "other"),
    });
    catalog = parseCatalog(body, url, bookId);
  }

  const image = values.host === "image";
  const host = image ? IMAGE_HOST : TEXT_HOST;
  const urls = [
    ...new Set(
      image
        ? illustrationUrls(catalog, store?.imageUrls() ?? [])
        : catalog.volumes.flatMap((volume) =>
            volume.chapters.flatMap((chapter) =>
              chapter.kind === "resolved" ? [chapter.url] : [],
            ),
          ),
    ),
  ].filter((url) => new URL(url).host === host);
  if (urls.length === 0) {
    process.stderr.write(
      `book ${bookId} has nothing on ${host} to ask for` +
        `${image ? "; download a volume with illustrations first and pass its --cache-dir" : ""}\n`,
    );
    process.exit(1);
  }

  let transport = transportAt(Number(start));
  let current = Number(start);
  const request = async (
    url: string,
    intervalMs: number,
  ): Promise<string | undefined> => {
    if (intervalMs !== current) {
      // A new transport starts without a wait; keep the steps apart.
      transport = transportAt(intervalMs);
      current = intervalMs;
      await defaultSleep(intervalMs);
    }
    // Every answer is accepted here and judged below, so nothing is retried.
    const accept = <T>(headers: Record<string, string>): RequestOptions<T> => ({
      headers,
      inspect: () => ({ type: "ok" }),
    });
    try {
      if (!image) {
        return chapterProblem(
          await transport.getText(url, accept(pageHeaders)),
        );
      }
      const record = store?.image(url);
      return imageProblem(
        await transport.getBinary(
          url,
          accept({ accept: "image/*", referer: IMAGE_REFERER }),
        ),
        record?.status === "ok" ? record.file.split(".")[0] : undefined,
      );
    } catch (error) {
      if (error instanceof RequestError) return error.message;
      throw error;
    }
  };

  const result = await measure({
    minMs: Number(values.min),
    onStep: (ms) =>
      process.stderr.write(`trying ${ms} ms for ${perStep} requests\n`),
    request,
    requestsPerStep: Number(perStep),
    startMs: Number(start),
    urls,
  });
  process.stdout.write(
    `${JSON.stringify({ host, urls: urls.length, ...result }, null, 2)}\n`,
  );
}

if (import.meta.main) await main();
