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
 * Starting points for the adaptive pacing; every machine then keeps its own
 * learned safe interval in the cache.
 *
 * - Image host: measured on its own on 2026-12-23, not yet confirmed by
 *   downloading a whole volume with its text. It serves about 12 illustrations per 10
 *   seconds and answers the next one with HTTP 429 and `retry-after: 10`; 900 ms
 *   was still limited after a minute, 950 ms was not for 190 requests in a row.
 *   The adaptation must not go below that, so both values are the same.
 * - Text host: provisional, not confirmed by downloading a whole volume. Its
 *   limit is not known: at a fixed 3000 ms the site answered with a verification
 *   page after about 51, 76 and 89 chapter pages in three runs, so a download of
 *   several volumes may still be stopped. Both values are the same so that the
 *   adaptation never goes faster than what was tried.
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
    initialIntervalMs: 950,
    maxIntervalMs: 5_000,
    minIntervalMs: 950,
  },
  [TEXT_HOST]: {
    ...shared,
    initialIntervalMs: 3_000,
    maxIntervalMs: 15_000,
    minIntervalMs: 3_000,
  },
};
