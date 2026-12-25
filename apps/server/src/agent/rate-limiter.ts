// Client-side pacing (LLM_MAX_RPM): at most `rpm` model requests in any
// sliding 60-second window, per model, shared by every turn in the process.
// Waiters are served first come, first served. A caller is never queued past
// its own deadline: if its turn would come later it is refused at once, and a
// timer refuses it at the deadline in case the queue moved slower than planned.

export interface Timers {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realTimers: Timers = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

export class PacingRefused extends Error {
  constructor(readonly waitMs: number) {
    super('pacing: the next free slot is after the deadline');
    this.name = 'PacingRefused';
  }
}

interface Waiter {
  resolve: () => void;
  reject: (e: unknown) => void;
  cleanup: () => void;
}

export class SlidingWindowLimiter {
  private readonly grants: number[] = [];
  private readonly queue: Waiter[] = [];
  private timer: unknown = null;

  constructor(
    readonly rpm: number,
    private readonly timers: Timers = realTimers,
    readonly windowMs = 60_000,
  ) {
    if (!Number.isInteger(rpm) || rpm < 1) throw new Error('rpm must be a positive integer');
  }

  private prune(now: number) {
    while (this.grants.length && this.grants[0]! <= now - this.windowMs) this.grants.shift();
  }

  /** When a caller joining the queue now would be granted, if nothing else changes. */
  estimate(now: number = this.timers.now()): number {
    this.prune(now);
    const times = [...this.grants];
    let at = now;
    for (let i = 0; i <= this.queue.length; i++) {
      at = times.length >= this.rpm ? Math.max(now, times[times.length - this.rpm]! + this.windowMs) : now;
      times.push(at);
    }
    return at;
  }

  /** Queue length, for tests and logs. */
  get waiting(): number {
    return this.queue.length;
  }

  /**
   * Take a slot. Resolves when granted; rejects with PacingRefused when the
   * slot would come after `deadline`, or with the abort reason on abort.
   */
  acquire(deadline: number, signal?: AbortSignal): Promise<void> {
    const now = this.timers.now();
    if (signal?.aborted) return Promise.reject(signal.reason);
    const at = this.estimate(now);
    // A slot that is free now is never refused: a caller with no time to wait
    // passes `now` as its deadline, and the clock may have ticked since.
    if (at > now && at > deadline) return Promise.reject(new PacingRefused(at - now));
    if (at <= now && this.queue.length === 0) {
      this.grants.push(now);
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const onAbort = () => remove(signal?.reason);
      const deadlineTimer = this.timers.setTimeout(() => remove(new PacingRefused(0)), Math.max(0, deadline - now));
      const waiter: Waiter = {
        resolve,
        reject,
        cleanup: () => {
          this.timers.clearTimeout(deadlineTimer);
          signal?.removeEventListener('abort', onAbort);
        },
      };
      const remove = (reason: unknown) => {
        const i = this.queue.indexOf(waiter);
        if (i < 0) return;
        this.queue.splice(i, 1);
        waiter.cleanup();
        reject(reason);
        this.schedule();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.queue.push(waiter);
      this.schedule();
    });
  }

  private schedule() {
    if (this.timer !== null) {
      this.timers.clearTimeout(this.timer);
      this.timer = null;
    }
    const now = this.timers.now();
    this.prune(now);
    while (this.queue.length && this.grants.length < this.rpm) {
      const w = this.queue.shift()!;
      this.grants.push(now);
      w.cleanup();
      w.resolve();
    }
    if (!this.queue.length) return;
    const openAt = this.grants[0]! + this.windowMs;
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      this.schedule();
    }, Math.max(0, openAt - now));
  }
}
