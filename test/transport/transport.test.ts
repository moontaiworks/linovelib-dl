import { describe, expect, it } from "vitest";

import type { PacingPolicy } from "../../src/transport/host-pacer.ts";
import type { TransportEvent } from "../../src/transport/transport.ts";

import { RequestError, ThrottledError } from "../../src/errors.ts";
import { Transport } from "../../src/transport/transport.ts";
import { VirtualClock } from "../helpers/clock.ts";

const POLICY: PacingPolicy = {
  cooldownBaseMs: 1000,
  cooldownMaxMs: 4000,
  initialIntervalMs: 100,
  maxIntervalMs: 1000,
  minIntervalMs: 10,
  slowDownFactor: 2,
  speedUpAfter: 100,
  speedUpFactor: 0.5,
};

function setup(
  responder: (url: string, call: number) => Promise<Response> | Response,
  budgetMs = 10_000,
) {
  const clock = new VirtualClock();
  const events: TransportEvent[] = [];
  const calls: { at: number; url: string }[] = [];
  const transport = new Transport({
    fetch: async (input) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url;
      calls.push({ at: clock.now, url });
      return responder(url, calls.length);
    },
    now: clock.nowFn,
    onEvent: (event) => events.push(event),
    policies: { "*": POLICY },
    retryBaseMs: 500,
    sleep: clock.sleep,
    throttleBudgetMs: budgetMs,
  });
  return { calls, clock, events, transport };
}

describe("Transport", () => {
  it("retries network errors and 5xx with exponential backoff", async () => {
    const { calls, events, transport } = setup((_url, call) => {
      if (call === 1) throw new TypeError("fetch failed");
      if (call === 2) return new Response("busy", { status: 503 });
      return new Response("ok");
    });
    const response = await transport.getText("https://a.test/x");
    expect(response.body).toBe("ok");
    expect(calls).toHaveLength(3);
    expect(
      events
        .filter((event) => event.type === "retry")
        .map((event) => event.type === "retry" && event.delayMs),
    ).toEqual([500, 1000]);
  });

  it("gives up after the attempt limit", async () => {
    const { transport } = setup(() => new Response("down", { status: 500 }));
    await expect(transport.getText("https://a.test/x")).rejects.toBeInstanceOf(
      RequestError,
    );
  });

  it("fails fast on 4xx", async () => {
    const { calls, transport } = setup(
      () => new Response("nope", { status: 403 }),
    );
    await expect(transport.getText("https://a.test/x")).rejects.toThrow(
      /HTTP 403/,
    );
    expect(calls).toHaveLength(1);
  });

  it("cools down on throttling, honouring Retry-After, then continues", async () => {
    const { calls, events, transport } = setup((_url, call) =>
      call === 1
        ? new Response("slow down", {
            headers: { "retry-after": "3" },
            status: 429,
          })
        : new Response("ok"),
    );
    await transport.getText("https://a.test/x");
    expect(calls[1]!.at - calls[0]!.at).toBe(3000);
    expect(events[0]).toMatchObject({ cooldownMs: 3000, type: "throttled" });
  });

  it("treats a custom verdict (e.g. a truncated page) as throttling", async () => {
    const { calls, transport } = setup(
      (_url, call) => new Response(call < 3 ? "truncated" : "full"),
    );
    const response = await transport.getText("https://a.test/x", {
      inspect: (result) =>
        result.body === "truncated" ? { type: "throttled" } : { type: "ok" },
    });
    expect(response.body).toBe("full");
    expect(calls).toHaveLength(3);
    expect(transport.pacingStates()["a.test"]?.intervalMs).toBe(400);
  });

  it("stops with a resumable error when throttling outlasts the budget", async () => {
    const { transport } = setup(
      () => new Response("slow", { status: 429 }),
      5000,
    );
    await expect(transport.getText("https://a.test/x")).rejects.toBeInstanceOf(
      ThrottledError,
    );
  });

  it("paces each host on its own, so hosts run in parallel", async () => {
    const { calls, transport } = setup(() => new Response("ok"));
    await Promise.all([
      transport.getText("https://text.test/1"),
      transport.getText("https://img.test/1"),
      transport.getText("https://text.test/2"),
      transport.getText("https://img.test/2"),
    ]);
    const at = (url: string) => calls.find((call) => call.url === url)!.at;
    expect(at("https://img.test/1")).toBe(at("https://text.test/1"));
    expect(at("https://text.test/2") - at("https://text.test/1")).toBe(100);
  });
});
