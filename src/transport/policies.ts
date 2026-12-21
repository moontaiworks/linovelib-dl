import type { PacingPolicy } from "./host-pacer.ts";

/** Host serving chapter pages, catalogs and the reader script. */
export const TEXT_HOST = "tw.linovelib.com";

/** Host serving illustrations and covers. */
export const IMAGE_HOST = "img3.readpai.com";

const shared = {
  cooldownBaseMs: 30_000,
  cooldownMaxMs: 15 * 60_000,
  slowDownFactor: 1.5,
  speedUpAfter: 15,
  speedUpFactor: 0.85,
} satisfies Partial<PacingPolicy>;

/**
 * Starting points for the adaptive pacing. The text host's values are a
 * conservative guess until the limit is measured on a real machine; every
 * machine then keeps its own learned safe interval in the cache.
 */
export const DEFAULT_POLICIES: Record<string, PacingPolicy> & {
  "*": PacingPolicy;
} = {
  "*": {
    ...shared,
    initialIntervalMs: 500,
    maxIntervalMs: 10_000,
    minIntervalMs: 100,
  },
  [IMAGE_HOST]: {
    ...shared,
    initialIntervalMs: 200,
    maxIntervalMs: 5_000,
    minIntervalMs: 50,
  },
  [TEXT_HOST]: {
    ...shared,
    initialIntervalMs: 600,
    maxIntervalMs: 15_000,
    minIntervalMs: 150,
  },
};
