import type { Logger } from "../logger.ts";
import type { PacingPolicy } from "../transport/host-pacer.ts";
import type { TransportEvent } from "../transport/transport.ts";

import { silentLogger } from "../logger.ts";
import { SITE_ORIGIN } from "../site/urls.ts";
import { MachineStore } from "../store/machine-store.ts";
import { defaultCacheDir } from "../store/paths.ts";
import { DEFAULT_POLICIES } from "../transport/policies.ts";
import { formatDuration, Transport } from "../transport/transport.ts";
import { SiteClient } from "./site-client.ts";

/** Options shared by every command that talks to the site. */
export interface SessionOptions {
  /** Cache root; defaults to the platform's user cache directory. */
  cacheDir?: string | undefined;
  /** Replaces `fetch`, for tests and custom networking. */
  fetch?: typeof fetch;
  /** Fixed interval between requests to a host, disabling the adaptive pacing. */
  intervalMs?: number | undefined;
  logger?: Logger;
  now?: () => number;
  /** Site origin, for tests. */
  origin?: string;
  /** Pacing policy overrides by host (`*` for the default). */
  policies?: Partial<Record<string, PacingPolicy>>;
  /** Backoff base for transient errors. */
  retryBaseMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** How long one request may wait out throttling before the run stops. */
  throttleBudgetMs?: number;
  timeoutMs?: number;
  userAgent?: string | undefined;
}

export interface Session {
  cacheDir: string;
  client: SiteClient;
  /** Saves what was learned about each host's speed. */
  close(): Promise<void>;
  log: Logger;
  machine: MachineStore;
  transport: Transport;
}

export async function openSession(options: SessionOptions): Promise<Session> {
  const log = options.logger ?? silentLogger;
  const cacheDir = options.cacheDir ?? defaultCacheDir();
  const machine = await MachineStore.open(cacheDir);
  const policies = { ...DEFAULT_POLICIES };
  for (const [host, policy] of Object.entries(options.policies ?? {})) {
    if (policy) policies[host] = policy;
  }

  const transport = new Transport({
    fixedIntervalMs: options.intervalMs,
    learnedIntervals: machine.learnedIntervals(),
    onEvent: (event) => logTransportEvent(log, event),
    policies,
    userAgent: options.userAgent,
    ...(options.fetch ? { fetch: options.fetch } : {}),
    ...(options.now ? { now: options.now } : {}),
    ...(options.sleep ? { sleep: options.sleep } : {}),
    ...(options.retryBaseMs === undefined
      ? {}
      : { retryBaseMs: options.retryBaseMs }),
    ...(options.throttleBudgetMs === undefined
      ? {}
      : { throttleBudgetMs: options.throttleBudgetMs }),
    ...(options.timeoutMs === undefined
      ? {}
      : { timeoutMs: options.timeoutMs }),
  });
  const client = new SiteClient(
    transport,
    machine,
    log,
    options.origin ?? SITE_ORIGIN,
  );

  return {
    cacheDir,
    client,
    close: async () => {
      if (options.intervalMs === undefined) {
        await machine.rememberPacing(transport.pacingStates());
      }
    },
    log,
    machine,
    transport,
  };
}

function logTransportEvent(log: Logger, event: TransportEvent): void {
  switch (event.type) {
    case "retry":
      log.warn(
        `retrying in ${formatDuration(event.delayMs)} (attempt ${event.attempt}): ${event.reason} (${event.url})`,
      );
      return;
    case "speedUp":
      log.debug(`${event.host}: interval now ${event.intervalMs} ms`);
      return;
    case "throttled":
      log.warn(
        `${event.host} is limiting requests; pausing ${formatDuration(event.cooldownMs)}, ` +
          `then continuing at one request every ${event.intervalMs} ms`,
      );
      return;
  }
}
