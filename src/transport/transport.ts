import type { HostPacerState, PacingPolicy } from "./host-pacer.ts";

import { RequestError, ThrottledError } from "../errors.ts";
import { defaultSleep, HostPacer } from "./host-pacer.ts";

export interface TransportResponse<T> {
  body: T;
  headers: Headers;
  status: number;
  url: string;
}

/**
 * What to do with a response:
 *
 * - `ok`: accept it.
 * - `throttled`: the host is limiting us; cool down, slow down and try again.
 * - `retry`: a transient failure; back off and try again.
 * - `fail`: give up with this error.
 */
export type Verdict =
  | { error: Error; type: "fail" }
  | { minimumCooldownMs?: number; type: "throttled" }
  | { reason: string; type: "retry" }
  | { type: "ok" };

export interface RequestOptions<T> {
  headers?: Record<string, string>;
  /** Decides what a response means; defaults to {@link defaultInspect}. */
  inspect?: (response: TransportResponse<T>) => Verdict;
}

/** Things worth telling the user about while a download runs. */
export type TransportEvent =
  | {
      attempt: number;
      delayMs: number;
      reason: string;
      type: "retry";
      url: string;
    }
  | {
      cooldownMs: number;
      host: string;
      intervalMs: number;
      type: "throttled";
      url: string;
    }
  | { host: string; intervalMs: number; type: "speedUp" };

export interface TransportOptions {
  fetch?: typeof fetch;
  /** Fixed interval for every host, disabling the adaptation (`--interval`). */
  fixedIntervalMs?: number | undefined;
  /** Safe intervals learned on this machine, by host. */
  learnedIntervals?: Record<string, number>;
  /** Attempts per request for network errors and transient HTTP errors. */
  maxAttempts?: number;
  now?: () => number;
  onEvent?: (event: TransportEvent) => void;
  /** Pacing policy by host; `*` applies to hosts not listed. */
  policies: Record<string, PacingPolicy> & { "*": PacingPolicy };
  /** First backoff delay for transient errors; doubles on each attempt. */
  retryBaseMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** Total time a single request may spend cooling down before giving up. */
  throttleBudgetMs?: number;
  /** Per-attempt timeout. */
  timeoutMs?: number;
  userAgent?: string | undefined;
}

/**
 * The only component that talks to the network. Each host gets its own
 * {@link HostPacer}, so text pages and images are fetched in parallel while
 * each host sees one request at a time.
 */
export class Transport {
  private readonly fetchImpl: typeof fetch;
  private readonly maxAttempts: number;
  private readonly now: () => number;
  private readonly options: TransportOptions;
  private readonly pacers = new Map<string, HostPacer>();
  private readonly retryBaseMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly throttleBudgetMs: number;
  private readonly timeoutMs: number;

  constructor(options: TransportOptions) {
    this.options = options;
    this.fetchImpl = options.fetch ?? fetch;
    this.maxAttempts = options.maxAttempts ?? 5;
    this.now = options.now ?? Date.now;
    this.retryBaseMs = options.retryBaseMs ?? 2_000;
    this.sleep = options.sleep ?? defaultSleep;
    this.throttleBudgetMs = options.throttleBudgetMs ?? 60 * 60_000;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  async getBinary(
    url: string,
    options: RequestOptions<Uint8Array> = {},
  ): Promise<TransportResponse<Uint8Array>> {
    return this.request(
      url,
      options,
      async (response) => new Uint8Array(await response.arrayBuffer()),
    );
  }

  async getText(
    url: string,
    options: RequestOptions<string> = {},
  ): Promise<TransportResponse<string>> {
    return this.request(url, options, (response) => response.text());
  }

  /** The pacing state of every host used so far, for saving and reporting. */
  pacingStates(): Record<string, HostPacerState> {
    return Object.fromEntries(
      [...this.pacers].map(([host, pacer]) => [host, pacer.state]),
    );
  }

  private pacerFor(host: string): HostPacer {
    let pacer = this.pacers.get(host);
    if (!pacer) {
      const policy = this.options.policies[host] ?? this.options.policies["*"];
      pacer = new HostPacer(host, policy, {
        fixedIntervalMs: this.options.fixedIntervalMs,
        learnedIntervalMs: this.options.learnedIntervals?.[host],
        now: this.now,
        sleep: this.sleep,
      });
      this.pacers.set(host, pacer);
    }
    return pacer;
  }

  private async request<T>(
    url: string,
    options: RequestOptions<T>,
    readBody: (response: Response) => Promise<T>,
  ): Promise<TransportResponse<T>> {
    const host = new URL(url).host;
    const pacer = this.pacerFor(host);
    const inspect = options.inspect ?? defaultInspect;
    const headers: Record<string, string> = { ...options.headers };
    if (this.options.userAgent) headers["user-agent"] = this.options.userAgent;

    let attempt = 0;
    let throttledMs = 0;

    for (;;) {
      attempt++;
      let verdict: Verdict;
      let result: TransportResponse<T> | undefined;

      try {
        result = await pacer.schedule(async () => {
          const response = await this.fetchImpl(url, {
            headers,
            redirect: "follow",
            signal: AbortSignal.timeout(this.timeoutMs),
          });
          return {
            body: await readBody(response),
            headers: response.headers,
            status: response.status,
            url: response.url || url,
          };
        });
        verdict = inspect(result);
      } catch (error) {
        verdict = { reason: describeError(error), type: "retry" };
      }

      if (verdict.type === "ok" && result) {
        const faster = pacer.reportOk();
        if (faster !== undefined) {
          this.options.onEvent?.({ host, intervalMs: faster, type: "speedUp" });
        }
        return result;
      }

      if (verdict.type === "fail") {
        throw verdict.error;
      }

      if (verdict.type === "throttled") {
        const cooldownMs = pacer.reportThrottled(verdict.minimumCooldownMs);
        throttledMs += cooldownMs;
        if (throttledMs > this.throttleBudgetMs) {
          throw new ThrottledError(
            `${host} kept limiting requests for more than ${formatDuration(this.throttleBudgetMs)}`,
            {
              hint: "Everything downloaded so far is cached. Run the same command again later to continue.",
            },
          );
        }
        this.options.onEvent?.({
          cooldownMs,
          host,
          intervalMs: pacer.state.intervalMs,
          type: "throttled",
          url,
        });
        attempt = 0;
        continue;
      }

      if (verdict.type === "retry") {
        if (attempt >= this.maxAttempts) {
          throw new RequestError(
            url,
            `request failed after ${attempt} attempts: ${verdict.reason} (${url})`,
            {
              ...(result ? { status: result.status } : {}),
            },
          );
        }
        const delayMs = this.retryBaseMs * 2 ** (attempt - 1);
        this.options.onEvent?.({
          attempt,
          delayMs,
          reason: verdict.reason,
          type: "retry",
          url,
        });
        await this.sleep(delayMs);
        continue;
      }

      throw new RequestError(url, `unexpected response for ${url}`);
    }
  }
}

/** HTTP 2xx is ok, 429 is throttling, 408 and 5xx are retried, anything else fails. */
export function defaultInspect<T>(response: TransportResponse<T>): Verdict {
  const { status } = response;
  if (status >= 200 && status < 300) {
    return { type: "ok" };
  }
  if (status === 429) {
    const retryAfter = parseRetryAfter(response.headers.get("retry-after"));
    return retryAfter === undefined
      ? { type: "throttled" }
      : { minimumCooldownMs: retryAfter, type: "throttled" };
  }
  if (status === 408 || status >= 500) {
    return { reason: `HTTP ${status}`, type: "retry" };
  }
  return {
    error: new RequestError(
      response.url,
      `HTTP ${status} for ${response.url}`,
      { status },
    ),
    type: "fail",
  };
}

function parseRetryAfter(value: null | string): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function describeError(error: unknown): string {
  if (error instanceof Error) {
    const cause =
      error.cause instanceof Error ? `: ${error.cause.message}` : "";
    return `${error.name === "TimeoutError" ? "timed out" : error.message}${cause}`;
  }
  return String(error);
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  if (ms < 60_000) return `${Math.round(ms / 100) / 10} s`;
  return `${Math.round(ms / 6000) / 10} min`;
}
