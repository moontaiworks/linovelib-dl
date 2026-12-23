/** What was sent to one host during a run. */
export interface HostRequests {
  medianIntervalMs: null | number;
  /** Requests that got no answer or an HTTP error. */
  notOk: number;
  requests: number;
  shortestIntervalMs: null | number;
}

/** Wraps `fetch` and keeps when each request started, to show the pace a run really had. */
export class RequestLog {
  private readonly entries: { at: number; host: string; ok: boolean }[] = [];
  private readonly now: () => number;
  private readonly send: typeof fetch;

  constructor(
    send: typeof fetch = globalThis.fetch,
    now: () => number = Date.now,
  ) {
    this.send = send;
    this.now = now;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    const entry = { at: this.now(), host: new URL(url).host, ok: false };
    this.entries.push(entry);
    const response = await this.send(input, init);
    entry.ok = response.ok;
    return response;
  };

  byHost(): Record<string, HostRequests> {
    const hosts = new Set(this.entries.map((entry) => entry.host));
    return Object.fromEntries(
      [...hosts].map((host) => {
        const entries = this.entries.filter((entry) => entry.host === host);
        const intervals = entries
          .slice(1)
          .map((entry, index) => entry.at - (entries[index]?.at ?? entry.at))
          .sort((a, b) => a - b);
        return [
          host,
          {
            medianIntervalMs:
              intervals[Math.floor(intervals.length / 2)] ?? null,
            notOk: entries.filter((entry) => !entry.ok).length,
            requests: entries.length,
            shortestIntervalMs: intervals[0] ?? null,
          },
        ];
      }),
    );
  }
}
