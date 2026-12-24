import { describe, expect, it } from "vitest";

import type { PacingPolicy } from "../../src/transport/host-pacer.ts";

import { HostPacer } from "../../src/transport/host-pacer.ts";
import {
  DEFAULT_POLICIES,
  IMAGE_HOST,
  TEXT_HOST,
} from "../../src/transport/policies.ts";
import { VirtualClock } from "../helpers/clock.ts";

const POLICY: PacingPolicy = {
  cooldownBaseMs: 30_000,
  cooldownMaxMs: 120_000,
  initialIntervalMs: 1000,
  maxIntervalMs: 10_000,
  minIntervalMs: 100,
  slowDownFactor: 1.5,
  speedUpAfter: 3,
  speedUpFactor: 0.5,
};

function pacer(options: { fixed?: number; learned?: number } = {}) {
  const clock = new VirtualClock();
  const instance = new HostPacer("example.test", POLICY, {
    fixedIntervalMs: options.fixed,
    learnedIntervalMs: options.learned,
    now: clock.nowFn,
    sleep: clock.sleep,
  });
  return { clock, pacer: instance };
}

describe("HostPacer", () => {
  it("spaces requests to a host by the current interval", async () => {
    const { clock, pacer: p } = pacer();
    const starts: number[] = [];
    for (let i = 0; i < 3; i++)
      await p.schedule(() => Promise.resolve(starts.push(clock.now)));
    expect(starts[1]! - starts[0]!).toBe(1000);
    expect(starts[2]! - starts[1]!).toBe(1000);
  });

  it("runs one request at a time even when called concurrently", async () => {
    const { pacer: p } = pacer();
    let running = 0;
    let maxRunning = 0;
    await Promise.all(
      [1, 2, 3].map(() =>
        p.schedule(async () => {
          running++;
          maxRunning = Math.max(maxRunning, running);
          await Promise.resolve();
          running--;
        }),
      ),
    );
    expect(maxRunning).toBe(1);
  });

  it("speeds up after a run of good responses and remembers the safe interval", () => {
    const { pacer: p } = pacer();
    expect([p.reportOk(), p.reportOk(), p.reportOk()]).toEqual([
      undefined,
      undefined,
      500,
    ]);
    expect(p.state).toEqual({ intervalMs: 500, safeIntervalMs: 1000 });
    p.reportOk();
    p.reportOk();
    p.reportOk();
    expect(p.state).toEqual({ intervalMs: 250, safeIntervalMs: 500 });
  });

  it("cools down and restarts a notch slower than the last safe interval when throttled", () => {
    const { clock, pacer: p } = pacer();
    for (let i = 0; i < 6; i++) p.reportOk(); // safe 500, now at 250
    expect(p.reportThrottled()).toBe(30_000);
    expect(p.state.intervalMs).toBe(750); // 500 * 1.5
    expect(p.state.safeIntervalMs).toBe(500);

    // Never speeds back into the interval that was throttled.
    for (let i = 0; i < 30; i++) p.reportOk();
    expect(p.state.intervalMs).toBeGreaterThan(250);
    expect(clock.now).toBe(1_000_000);
  });

  it("escalates the cooldown on repeated throttling and caps it", () => {
    const { pacer: p } = pacer();
    expect([
      p.reportThrottled(),
      p.reportThrottled(),
      p.reportThrottled(),
      p.reportThrottled(),
    ]).toEqual([30_000, 60_000, 120_000, 120_000]);
    p.reportOk();
    expect(p.reportThrottled()).toBe(30_000);
  });

  it("waits out the cooldown before the next request", async () => {
    const { clock, pacer: p } = pacer();
    await p.schedule(() => Promise.resolve());
    const throttledAt = clock.now;
    p.reportThrottled(45_000);
    await p.schedule(() => Promise.resolve());
    expect(clock.now - throttledAt).toBe(45_000);
  });

  it("starts from the interval learned on this machine", () => {
    expect(pacer({ learned: 300 }).pacer.state).toEqual({
      intervalMs: 300,
      safeIntervalMs: 300,
    });
  });

  it("keeps a fixed interval", () => {
    const { pacer: p } = pacer({ fixed: 2000 });
    for (let i = 0; i < 10; i++) p.reportOk();
    p.reportThrottled();
    expect(p.state.intervalMs).toBe(2000);
  });
});

describe("DEFAULT_POLICIES", () => {
  it("never asks the image host for more than it serves in 10 seconds", async () => {
    const clock = new VirtualClock();
    const pacer = new HostPacer(IMAGE_HOST, DEFAULT_POLICIES[IMAGE_HOST]!, {
      // A cache from an older version may have learned a faster interval.
      learnedIntervalMs: 50,
      now: clock.nowFn,
      sleep: clock.sleep,
    });
    const starts: number[] = [];
    for (let i = 0; i < 200; i++) {
      await pacer.schedule(() => {
        starts.push(clock.now);
        return Promise.resolve();
      });
      pacer.reportOk();
    }
    const busiest = Math.max(
      ...starts.map(
        (from) =>
          starts.filter((at) => at >= from && at < from + 10_000).length,
      ),
    );
    expect(busiest).toBeLessThan(12);
  });

  it.each([undefined, 150])(
    "never asks the text host faster than every 3 seconds (learned: %s)",
    async (learnedIntervalMs) => {
      const clock = new VirtualClock();
      const pacer = new HostPacer(TEXT_HOST, DEFAULT_POLICIES[TEXT_HOST]!, {
        learnedIntervalMs,
        now: clock.nowFn,
        sleep: clock.sleep,
      });
      const starts: number[] = [];
      for (let i = 0; i < 50; i++) {
        await pacer.schedule(() => {
          starts.push(clock.now);
          return Promise.resolve();
        });
        pacer.reportOk();
      }
      const gaps = starts.slice(1).map((at, index) => at - starts[index]!);
      expect(new Set(gaps)).toEqual(new Set([3000]));
    },
  );
});
