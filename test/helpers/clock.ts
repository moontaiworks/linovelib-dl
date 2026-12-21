/** A clock that only moves when the code under test sleeps. */
export class VirtualClock {
  now = 1_000_000;
  readonly sleeps: number[] = [];

  readonly nowFn = (): number => this.now;

  readonly sleep = (ms: number): Promise<void> => {
    this.sleeps.push(ms);
    this.now += ms;
    return Promise.resolve();
  };
}
