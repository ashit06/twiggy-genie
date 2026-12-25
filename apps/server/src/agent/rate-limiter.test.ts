import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PacingRefused, SlidingWindowLimiter } from './rate-limiter';

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('SlidingWindowLimiter', () => {
  it('grants rpm calls per sliding minute, then serves waiters first come, first served', async () => {
    const lim = new SlidingWindowLimiter(2);
    const far = Date.now() + 600_000;
    await lim.acquire(far);
    await vi.advanceTimersByTimeAsync(10_000);
    await lim.acquire(far);
    const order: string[] = [];
    const p1 = lim.acquire(far).then(() => order.push('first'));
    const p2 = lim.acquire(far).then(() => order.push('second'));
    expect(lim.waiting).toBe(2);
    await vi.advanceTimersByTimeAsync(49_999); // t = 59.999 s: the first grant (t = 0) is still in the window
    expect(order).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(order).toEqual(['first']);
    await vi.advanceTimersByTimeAsync(10_000);
    await Promise.all([p1, p2]);
    expect(order).toEqual(['first', 'second']);
  });

  it('estimates the queue position and refuses a caller whose slot would come after its deadline', async () => {
    const lim = new SlidingWindowLimiter(1);
    const now = Date.now();
    await lim.acquire(now);
    expect(lim.estimate()).toBe(now + 60_000);
    const queued = lim.acquire(now + 120_000);
    expect(lim.estimate()).toBe(now + 120_000);
    await expect(lim.acquire(now + 90_000)).rejects.toBeInstanceOf(PacingRefused);
    expect(lim.waiting).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await queued;
  });

  it('a queued caller is dropped at its deadline and on abort, and the queue moves on', async () => {
    const lim = new SlidingWindowLimiter(1);
    const now = Date.now();
    await lim.acquire(now);
    const ctrl = new AbortController();
    const aborted = lim.acquire(now + 70_000, ctrl.signal);
    const later = lim.acquire(now + 200_000);
    ctrl.abort(new Error('gone'));
    await expect(aborted).rejects.toThrow('gone');
    expect(lim.waiting).toBe(1);
    await vi.advanceTimersByTimeAsync(60_000);
    await later;
    expect(lim.waiting).toBe(0);
  });
});

it('grants a free slot even when the clock ticked past a no-wait deadline', async () => {
  const limiter = new SlidingWindowLimiter(1);
  await expect(limiter.acquire(Date.now() - 5)).resolves.toBeUndefined();
  await expect(limiter.acquire(Date.now() - 5)).rejects.toThrow(/pacing/);
});
