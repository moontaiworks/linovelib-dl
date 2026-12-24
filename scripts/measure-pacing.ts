/**
 * Measures how fast a host can be asked before it starts limiting requests,
 * to set the defaults in src/transport/policies.ts. Run it on the machine the
 * defaults are for; it sends real requests.
 *
 *   node scripts/measure-pacing.ts <book> [startMs] [requestsPerStep] [options]
 *
 *   --host text|image   the host to measure (default: text)
 *   --cache-dir <dir>   reuse the catalog and image list of an earlier download
 *                       instead of asking the site for them, and keep the
 *                       catalog there; needed for the image host
 *   --min <ms>          stop after this interval (default: 50)
 *   --first <ids>       ask for these chapters first, in this order (chapter ids
 *                       separated by commas; text host only)
 *
 * Asks for chapter pages, or for illustrations, at a fixed interval, shortening
 * the interval by 20% after each step of requests. Stops at the first response
 * that is not what was asked for: a truncated page, a verification page, any
 * HTTP error, a dropped connection, or an image that differs from the cached
 * copy. Chapters are asked for page by page, like a download does. Nothing is
 * retried. Ctrl+C stops it too. To stay at one interval, set --min to startMs. To
 * go on from the step that was stopped, pass its interval as startMs. To check
 * whether the site answers again, ask for one page: requestsPerStep 1, with --min
 * set to startMs.
 *
 * Progress goes to stderr, starting with the largest number of requests the run
 * can send and how long that takes. However the run ends, stdout gets one JSON
 * document with every step measured so far and what stopped it (`stoppedBy`):
 *
 *   limited   a truncated page or HTTP 429
 *   refused   a verification page, or the site does not serve this client
 *   failed    anything else, such as a network error; says nothing about pacing
 *   user      Ctrl+C
 *
 * A limit that counts requests over a time window can take minutes to show: use
 * 100 requests or more per step.
 */
import { parseArgs } from "node:util";

import type { Catalog } from "../src/model.ts";
import type {
  RequestOptions,
  TransportResponse,
} from "../src/transport/transport.ts";

import {
  LinovelibError,
  RequestError,
  SiteRefusedError,
  UsageError,
} from "../src/errors.ts";
import { inspectPage, sniffImage } from "../src/pipeline/site-client.ts";
import { parseCatalog } from "../src/site/catalog.ts";
import { parseReadParams } from "../src/site/chapter-page.ts";
import {
  catalogUrl,
  chapterIdFromUrl,
  IMAGE_REFERER,
  isNavigableHref,
  pageNumberFromUrl,
  parseBookId,
  READER_COOKIE,
  SITE_ORIGIN,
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
  /** Whether the step got all its requests answered as expected. */
  complete: boolean;
  intervalMs: number;
  /** Requests answered as expected. */
  requests: number;
  /** Requests per second actually reached; slow responses lower it. */
  requestsPerSecond: number;
}

export interface Problem {
  detail: string;
  kind: "failed" | "limited" | "refused" | "user";
}

export interface Measurement {
  /** The shortest interval that got through a whole step. */
  lastSafeIntervalMs: null | number;
  steps: Step[];
  /** The interval in use when the run was stopped. */
  stoppedAtMs: null | number;
  /** What ended the run; `null` when every step was measured. */
  stoppedBy: null | Problem;
}

export interface MeasureOptions {
  /** Stop once this interval has been measured. */
  minMs: number;
  now?: () => number;
  onStep?: (intervalMs: number) => void;
  /** Sends one request at the given pace; returns what was wrong with the answer. */
  request: (url: string, intervalMs: number) => Promise<Problem | undefined>;
  requestsPerStep: number;
  startMs: number;
  /** Checked before each request; `true` ends the run. */
  stopped?: () => boolean;
  urls: string[];
}

/** The intervals a run goes through: 20% shorter each time, ending at `minMs`. */
export function stepIntervals(startMs: number, minMs: number): number[] {
  const intervals = [startMs];
  for (let last = startMs; last > minMs;) {
    last = Math.max(minMs, Math.round(last * 0.8));
    intervals.push(last);
  }
  return intervals;
}

/** Shortens the interval step by step until a request gets a bad answer. */
export async function measure(options: MeasureOptions): Promise<Measurement> {
  const now = options.now ?? Date.now;
  const steps: Step[] = [];
  let cursor = 0;
  let lastSafe: null | number = null;

  for (const intervalMs of stepIntervals(options.startMs, options.minMs)) {
    options.onStep?.(intervalMs);
    const startedAt = now();
    let requests = 0;
    let problem: Problem | undefined;
    while (!problem && requests < options.requestsPerStep) {
      if (options.stopped?.()) {
        problem = { detail: "interrupted", kind: "user" };
        break;
      }
      const url = options.urls[cursor++ % options.urls.length] as string;
      problem = await options.request(url, intervalMs);
      if (problem)
        problem = { ...problem, detail: `${problem.detail} (${url})` };
      else requests++;
    }

    const elapsed = Math.max(1, now() - startedAt);
    steps.push({
      complete: !problem,
      intervalMs,
      requests,
      requestsPerSecond: Math.round((requests / elapsed) * 100_000) / 100,
    });
    if (problem) {
      return {
        lastSafeIntervalMs: lastSafe,
        steps,
        stoppedAtMs: intervalMs,
        stoppedBy: problem,
      };
    }
    lastSafe = intervalMs;
  }
  return {
    lastSafeIntervalMs: lastSafe,
    steps,
    stoppedAtMs: null,
    stoppedBy: null,
  };
}

/** What is wrong with a chapter page, or `undefined` when it is complete. */
export function chapterProblem(
  response: TransportResponse<string>,
): Problem | undefined {
  const verdict = inspectPage(response, "chapter");
  const about = describeResponse(response, response.body);
  switch (verdict.type) {
    case "fail":
      return {
        detail: `${verdict.error.message}; ${about}`,
        kind: kindOf(verdict.error),
      };
    case "ok":
      return undefined;
    case "retry":
      return { detail: `${verdict.reason}; ${about}`, kind: "failed" };
    case "throttled":
      return {
        detail: `truncated page or HTTP 429; ${about}`,
        kind: "limited",
      };
  }
}

/** What is wrong with an image, or `undefined` when it is the expected file. */
export function imageProblem(
  response: TransportResponse<Uint8Array>,
  expectedSha256?: string,
): Problem | undefined {
  const reason =
    response.status !== 200
      ? "not served"
      : !sniffImage(response.body)
        ? "not an image"
        : expectedSha256 && sha256(response.body) !== expectedSha256
          ? "a different image than the cached copy"
          : undefined;
  return reason === undefined
    ? undefined
    : {
        detail: `${reason}; ${describeResponse(response, Buffer.from(response.body).toString("latin1"))}`,
        kind: response.status === 429 ? "limited" : "failed",
      };
}

function kindOf(error: Error): Problem["kind"] {
  if (error instanceof SiteRefusedError) return "refused";
  return error instanceof RequestError && error.status === 429
    ? "limited"
    : "failed";
}

/**
 * The stored images that are not volume covers. The image host limits
 * illustrations but not covers, so mixing them in would hide the limit.
 */
export function illustrationUrls(catalog: Catalog, stored: string[]): string[] {
  const covers = new Set(catalog.volumes.map((volume) => volume.coverUrl));
  return stored.filter((url) => !covers.has(url));
}

/**
 * The first page of every chapter in reading order, the `first` ones up front.
 * Those may be chapters the catalog shows without a link.
 */
export function chapterUrls(catalog: Catalog, first: string[]): string[] {
  const listed = catalog.volumes.flatMap((volume) =>
    volume.chapters.flatMap((chapter) =>
      chapter.kind === "resolved" ? [chapter.url] : [],
    ),
  );
  return [
    ...first.map(
      (id) => new URL(`/novel/${catalog.bookId}/${id}.html`, SITE_ORIGIN).href,
    ),
    ...listed,
  ];
}

/** The next page of the same chapter, or `undefined` on its last page. */
export function nextPageUrl(html: string, url: string): string | undefined {
  const link = parseReadParams(html).url_next;
  if (!link || !isNavigableHref(link)) return undefined;
  const next = new URL(link, url).href;
  return chapterIdFromUrl(next) === chapterIdFromUrl(url) &&
    pageNumberFromUrl(next) > pageNumberFromUrl(url)
    ? next
    : undefined;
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

export interface RunOptions {
  bookId: string;
  cacheDir?: string | undefined;
  fetch?: typeof fetch;
  /** Chapters to ask for before the others, by id. */
  first?: string[];
  host: "image" | "text";
  /** Receives progress lines. */
  log: (line: string) => void;
  minMs: number;
  now?: () => number;
  requestsPerStep: number;
  sleep?: (ms: number) => Promise<void>;
  startMs: number;
  stopped?: () => boolean;
}

export interface Report extends Measurement {
  bookId: string;
  /** Responses a CDN cache answered; the site itself did not see them. */
  cachedResponses: number;
  elapsedSeconds: number;
  host: string;
  startedAt: string;
  /** Requests sent to the host, including the catalog and the last, bad one. */
  totalRequests: number;
  /** Different addresses asked for in turn. */
  urls: number;
}

/** Measures one host and reports what was found, however the run ends. */
export async function run(options: RunOptions): Promise<Report> {
  const { bookId, log, minMs, requestsPerStep, startMs } = options;
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const image = options.host === "image";
  const host = image ? IMAGE_HOST : TEXT_HOST;
  const startedAt = now();
  let cachedResponses = 0;
  let totalRequests = 0;
  let urls: string[] = [];

  const report = (measurement: Measurement): Report => ({
    bookId,
    cachedResponses,
    elapsedSeconds: Math.round((now() - startedAt) / 1000),
    host,
    startedAt: new Date(startedAt).toISOString(),
    totalRequests,
    urls: urls.length,
    ...measurement,
  });

  const transportAt = (fixedIntervalMs: number) =>
    new Transport({
      fixedIntervalMs,
      maxAttempts: 1,
      now,
      policies: DEFAULT_POLICIES,
      sleep,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
  const pageHeaders = {
    accept: "text/html,application/xhtml+xml",
    cookie: READER_COOKIE,
  };

  const store = options.cacheDir
    ? await BookStore.open(options.cacheDir, bookId)
    : undefined;
  let catalog: Catalog | undefined = store?.catalog;
  if (!catalog) {
    if (!image) totalRequests++;
    try {
      const { body, url } = await transportAt(0).getText(catalogUrl(bookId), {
        headers: pageHeaders,
        inspect: (response) => {
          const verdict = inspectPage(response, "other");
          // Throttling is reported like any other bad answer, not waited out.
          return verdict.type === "throttled"
            ? {
                error: new RequestError(response.url, "HTTP 429", {
                  status: 429,
                }),
                type: "fail",
              }
            : verdict;
        },
      });
      catalog = parseCatalog(body, url, bookId);
      store?.setCatalog(catalog);
      await store?.save();
    } catch (error) {
      if (!(error instanceof LinovelibError)) throw error;
      return report({
        lastSafeIntervalMs: null,
        steps: [],
        stoppedAtMs: null,
        stoppedBy: { detail: `catalog: ${error.message}`, kind: kindOf(error) },
      });
    }
    await sleep(startMs);
  }

  urls = [
    ...new Set(
      image
        ? illustrationUrls(catalog, store?.imageUrls() ?? [])
        : chapterUrls(catalog, options.first ?? []),
    ),
  ].filter((url) => new URL(url).host === host);
  if (urls.length === 0) {
    throw new UsageError(
      `book ${bookId} has nothing on ${host} to ask for`,
      image
        ? {
            hint: "Download a volume with illustrations first and pass its --cache-dir.",
          }
        : {},
    );
  }

  const intervals = stepIntervals(startMs, minMs);
  const plannedMs =
    intervals.reduce((sum, ms) => sum + ms, 0) * requestsPerStep;
  log(
    `${intervals.length} steps (${intervals.join(", ")} ms), at most ` +
      `${intervals.length * requestsPerStep} requests to ${host}, about ` +
      `${Math.ceil(plannedMs / 60_000)} min, longer when responses are slower than the interval`,
  );
  if (urls.length < requestsPerStep) {
    log(
      `the book has ${urls.length} addresses, so each step asks for some of them more than once`,
    );
  }

  let transport = transportAt(startMs);
  let current = startMs;
  const measurement = await measure({
    minMs,
    now,
    onStep: (ms) => log(`trying ${ms} ms for ${requestsPerStep} requests`),
    request: async (url, intervalMs) => {
      if (intervalMs !== current) {
        // A new transport starts without a wait; keep the steps apart.
        transport = transportAt(intervalMs);
        current = intervalMs;
        await sleep(intervalMs);
      }
      // Every answer is accepted here and judged below, so nothing is retried.
      const accept = <T>(
        headers: Record<string, string>,
      ): RequestOptions<T> => ({
        headers,
        inspect: ({ headers: received }) => {
          if (received.get("cf-cache-status") === "HIT") cachedResponses++;
          return { type: "ok" };
        },
      });
      totalRequests++;
      try {
        if (!image) {
          const response = await transport.getText(url, accept(pageHeaders));
          const problem = chapterProblem(response);
          const next = problem ? undefined : nextPageUrl(response.body, url);
          // Ask for the rest of the chapter before the next one.
          if (next && !urls.includes(next))
            urls.splice(urls.indexOf(url) + 1, 0, next);
          return problem;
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
        if (error instanceof LinovelibError)
          return { detail: error.message, kind: "failed" };
        throw error;
      }
    },
    requestsPerStep,
    startMs,
    ...(options.stopped ? { stopped: options.stopped } : {}),
    urls,
  });
  log(summary(measurement, requestsPerStep));
  return report(measurement);
}

function summary(result: Measurement, requestsPerStep: number): string {
  if (!result.stoppedBy) return "every step was measured";
  const { detail, kind } = result.stoppedBy;
  return (
    `stopped at ${result.stoppedAtMs} ms after ` +
    `${result.steps.at(-1)?.requests ?? 0} of ${requestsPerStep} good answers: ${kind}, ${detail}`
  );
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      "cache-dir": { type: "string" },
      first: { type: "string" },
      host: { default: "text", type: "string" },
      min: { default: "50", type: "string" },
    },
  });
  const [book, start = "1500", perStep = "20"] = positionals;
  const { host } = values;
  if (
    !book ||
    (host !== "image" && host !== "text") ||
    (values.first !== undefined && !/^\d+(,\d+)*$/.test(values.first)) ||
    ![start, perStep, values.min].every((value) => /^[1-9]\d*$/.test(value))
  ) {
    process.stderr.write(
      "usage: node scripts/measure-pacing.ts <book> [startMs] [requestsPerStep]\n" +
        "         [--host text|image] [--cache-dir <dir>] [--min <ms>]\n" +
        "         [--first <chapter id,...>]\n",
    );
    process.exit(2);
  }

  let interrupted = false;
  process.once("SIGINT", () => {
    interrupted = true;
    process.stderr.write("stopping after the current request\n");
  });
  try {
    const report = await run({
      bookId: parseBookId(book),
      cacheDir: values["cache-dir"],
      ...(values.first ? { first: values.first.split(",") } : {}),
      host,
      log: (line) => process.stderr.write(`${line}\n`),
      minMs: Number(values.min),
      requestsPerStep: Number(perStep),
      startMs: Number(start),
      stopped: () => interrupted,
    });
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } catch (error) {
    if (!(error instanceof LinovelibError)) throw error;
    process.stderr.write(
      `${error.message}${error.hint ? `\n${error.hint}` : ""}\n`,
    );
    process.exitCode = 1;
  }
}

if (import.meta.main) await main();
