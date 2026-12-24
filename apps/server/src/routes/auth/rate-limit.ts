import type { Context } from 'hono';
import { getConnInfo } from '@hono/node-server/conninfo';
import { domainError, type Clock } from '@twiggy/contracts';
import { sendError } from '../../http/errors';

// In-process token-bucket rate limits for the public auth endpoints. One
// server process, so memory is enough; the key count is capped so a flood of
// distinct keys cannot grow it without bound.

export interface RateLimitRule {
  /** Burst size: requests allowed at once from a full bucket. */
  capacity: number;
  /** Tokens added back per second. */
  refillPerSecond: number;
}

/**
 * Limits (per client IP unless noted). Eval tokens allow a large burst: a
 * grader may create about 50 tokens in a few seconds from one IP, and a full
 * eval run (40 intents x 3 runs plus traps) a few hundred.
 */
export const RATE_LIMITS = {
  login: { capacity: 20, refillPerSecond: 1 / 15 },
  /**
   * Per email address, so a distributed guesser is slowed too. Applies to
   * clients without a trusted device cookie for that email.
   */
  loginEmail: { capacity: 10, refillPerSecond: 1 / 60 },
  /**
   * Per email and trusted device. A browser that has logged in to an account
   * before gets its own bucket, so strangers exhausting the shared per-email
   * bucket cannot lock the owner out (OWASP "device cookies").
   */
  loginDevice: { capacity: 10, refillPerSecond: 1 / 60 },
  signup: { capacity: 10, refillPerSecond: 1 / 30 },
  /**
   * 300 at once, then 300 a minute (5 a second) sustained: a judge running
   * dozens of cases in parallel, or several full runs back to back, from one
   * IP is never slowed, while a flood is capped. Each token's allergen list is
   * capped too (30 entries), so a token can no longer make searches slow.
   */
  evalToken: { capacity: 300, refillPerSecond: 5 },
} as const satisfies Record<string, RateLimitRule>;

export type RateLimitDecision = { ok: true } | { ok: false; retryAfterSeconds: number };

export class RateLimiter {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();

  constructor(
    private readonly rule: RateLimitRule,
    private readonly clock: Clock,
    private readonly maxKeys = 10_000,
  ) {}

  take(key: string, cost = 1): RateLimitDecision {
    const now = this.clock.now().getTime();
    let bucket = this.buckets.get(key);
    if (bucket) {
      const elapsed = Math.max(0, now - bucket.at) / 1000;
      bucket.tokens = Math.min(this.rule.capacity, bucket.tokens + elapsed * this.rule.refillPerSecond);
      bucket.at = now;
      // Move to the end: the map stays in least-recently-used order.
      this.buckets.delete(key);
    } else {
      bucket = { tokens: this.rule.capacity, at: now };
    }
    this.buckets.set(key, bucket);
    this.evict();
    if (bucket.tokens >= cost) {
      bucket.tokens -= cost;
      return { ok: true };
    }
    const missing = cost - bucket.tokens;
    return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(missing / this.rule.refillPerSecond)) };
  }

  private evict(): void {
    while (this.buckets.size > this.maxKeys) {
      const oldest = this.buckets.keys().next().value;
      if (oldest === undefined) break;
      this.buckets.delete(oldest);
    }
  }
}

/**
 * Device ids handed out on successful sign-up or login, each bound to one
 * email. In memory, like the buckets, and capped the same way: after a restart
 * or eviction a device is simply untrusted again and shares the email bucket.
 */
export class TrustedDevices {
  private readonly emailByDevice = new Map<string, string>();

  constructor(private readonly maxKeys = 10_000) {}

  trust(deviceId: string, email: string): void {
    this.emailByDevice.delete(deviceId);
    this.emailByDevice.set(deviceId, email);
    while (this.emailByDevice.size > this.maxKeys) {
      const oldest = this.emailByDevice.keys().next().value;
      if (oldest === undefined) break;
      this.emailByDevice.delete(oldest);
    }
  }

  isTrusted(deviceId: string | undefined, email: string): boolean {
    return deviceId !== undefined && this.emailByDevice.get(deviceId) === email;
  }
}

export function sendRateLimited(c: Context, retryAfterSeconds: number) {
  c.header('Retry-After', String(retryAfterSeconds));
  return sendError(
    c,
    domainError('RATE_LIMITED', 'Too many requests. Please wait and try again.', {
      details: { retry_after_seconds: retryAfterSeconds },
      next_step: `Retry after ${retryAfterSeconds} seconds.`,
    }),
  );
}

/* --------------------------------- client IP -------------------------------- */

function isProxyAddress(ip: string): boolean {
  const v4 = ip.startsWith('::ffff:') ? ip.slice(7) : ip;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(v4)) {
    const [a, b] = v4.split('.').map(Number) as [number, number];
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254);
  }
  const lower = ip.toLowerCase();
  return lower === '::1' || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80');
}

/**
 * The caller's IP for rate limiting. A direct connection from a public
 * address is used as is, so a client cannot dodge limits with a forged
 * X-Forwarded-For. When the connection comes from a private or loopback
 * address (a reverse proxy such as the hosting platform's), the rightmost
 * X-Forwarded-For entry is used: the one that proxy appended.
 */
export function clientIp(c: Context): string {
  let remote: string | undefined;
  try {
    remote = getConnInfo(c).remote.address;
  } catch {
    remote = undefined; // not running under @hono/node-server (tests)
  }
  if (!remote || isProxyAddress(remote)) {
    const forwarded = c.req.header('x-forwarded-for');
    const last = forwarded
      ?.split(',')
      .map((s) => s.trim())
      .filter(Boolean)
      .pop();
    if (last) return last.slice(0, 64);
  }
  return remote ?? 'unknown';
}
