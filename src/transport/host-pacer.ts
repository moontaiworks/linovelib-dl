/** How one host's request rate is chosen and adapted. */
export interface PacingPolicy {
  /** Waiting time before the first cooldown after a throttle signal. */
  cooldownBaseMs: number;
  /** Longest single cooldown. */
  cooldownMaxMs: number;
  /** Interval to start from when nothing has been learned on this machine. */
  initialIntervalMs: number;
  /** Slowest interval the adaptation goes to. */
  maxIntervalMs: number;
  /** Fastest interval the adaptation goes to. */
  minIntervalMs: number;
  /** How far above the last safe interval to restart after a throttle signal. */
  slowDownFactor: number;
  /** Consecutive good responses that confirm an interval as safe. */
  speedUpAfter: number;
  /** Multiplier applied to the interval after it is confirmed safe. */
  speedUpFactor: number;
}

export interface HostPacerState {
  /** Interval in use now. */
  intervalMs: number;
  /** Fastest interval confirmed safe in this run or a previous one. */
  safeIntervalMs: number | undefined;
}

export interface HostPacerOptions {
  /** Use this interval and never adapt (`--interval`). */
  fixedIntervalMs?: number | undefined;
  /** Safe interval learned on this machine by an earlier run. */
  learnedIntervalMs?: number | undefined;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * Serializes requests to one host and spaces them out. The interval adapts:
 * after `speedUpAfter` good responses in a row the interval is confirmed safe
 * and shortened; a throttle signal (a truncated page, HTTP 429) pauses the host
 * for a cooldown and restarts a notch slower than the last safe interval.
 * Intervals that triggered throttling are not tried again in the same run.
 */
export class HostPacer {
  readonly host: string;
  private consecutiveThrottles = 0;
  private readonly fixed: boolean;
  private intervalMs: number;
  private lastStart = Number.NEGATIVE_INFINITY;
  private queue: Promise<void> = Promise.resolve();
  private safeIntervalMs: number | undefined;
  private streak = 0;
  private unsafeBelowMs = 0;
  private readonly now: () => number;
  private readonly policy: PacingPolicy;
  private resumeAt = Number.NEGATIVE_INFINITY;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(
    host: string,
    policy: PacingPolicy,
    options: HostPacerOptions = {},
  ) {
    this.host = host;
    this.policy = policy;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? defaultSleep;
    this.fixed = options.fixedIntervalMs !== undefined;
    this.safeIntervalMs = options.learnedIntervalMs;
    this.intervalMs = this.clamp(
      options.fixedIntervalMs ??
        options.learnedIntervalMs ??
        policy.initialIntervalMs,
    );
    if (options.fixedIntervalMs !== undefined) {
      this.intervalMs = Math.max(0, options.fixedIntervalMs);
    }
  }

  get state(): HostPacerState {
    return { intervalMs: this.intervalMs, safeIntervalMs: this.safeIntervalMs };
  }

  /**
   * Runs `task` when this host's turn comes. Only one task per host runs at a
   * time, and consecutive tasks start at least the current interval apart.
   */
  async schedule<T>(task: () => Promise<T>): Promise<T> {
    const previous = this.queue;
    let release!: () => void;
    this.queue = new Promise<void>((resolve) => {
      release = resolve;
    });

    try {
      await previous;
      const startAt = Math.max(this.lastStart + this.intervalMs, this.resumeAt);
      const waitMs = startAt - this.now();
      if (waitMs > 0) {
        await this.sleep(waitMs);
      }
      this.lastStart = this.now();
      return await task();
    } finally {
      release();
    }
  }

  /** Records a good response. Returns the new interval when it changed. */
  reportOk(): number | undefined {
    this.consecutiveThrottles = 0;
    if (this.fixed) {
      return undefined;
    }

    this.streak++;
    if (this.streak < this.policy.speedUpAfter) {
      return undefined;
    }

    this.streak = 0;
    this.safeIntervalMs =
      this.safeIntervalMs === undefined
        ? this.intervalMs
        : Math.min(this.safeIntervalMs, this.intervalMs);

    const faster = this.clamp(
      Math.round(this.intervalMs * this.policy.speedUpFactor),
    );
    if (faster >= this.intervalMs || faster < this.unsafeBelowMs) {
      return undefined;
    }
    this.intervalMs = faster;
    return faster;
  }

  /**
   * Records a throttle signal: pauses the host for a cooldown and slows down.
   * Returns the cooldown that was applied, in milliseconds.
   */
  reportThrottled(minimumCooldownMs = 0): number {
    this.streak = 0;
    const cooldownMs = Math.max(
      minimumCooldownMs,
      Math.min(
        this.policy.cooldownMaxMs,
        this.policy.cooldownBaseMs * 2 ** this.consecutiveThrottles,
      ),
    );
    this.consecutiveThrottles++;
    this.resumeAt = this.now() + cooldownMs;

    if (!this.fixed) {
      // Anything at or below the interval that was throttled is unsafe for
      // the rest of this run; a confirmed safe interval that is now throttled
      // is no longer trusted.
      this.unsafeBelowMs = Math.max(this.unsafeBelowMs, this.intervalMs + 1);
      if (
        this.safeIntervalMs !== undefined &&
        this.safeIntervalMs <= this.intervalMs
      ) {
        this.safeIntervalMs = undefined;
      }
      const base = Math.max(this.safeIntervalMs ?? 0, this.intervalMs);
      this.intervalMs = this.clamp(
        Math.round(base * this.policy.slowDownFactor),
      );
    }

    return cooldownMs;
  }

  /** Resets the cooldown escalation after a transient error that was not throttling. */
  resetCooldown(): void {
    this.consecutiveThrottles = 0;
  }

  private clamp(value: number): number {
    return Math.min(
      this.policy.maxIntervalMs,
      Math.max(this.policy.minIntervalMs, value),
    );
  }
}

export function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}
