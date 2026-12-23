import { CONFIRMATION_ID_PREFIX, TOKEN_PREFIX } from './constants';

// Injected time and randomness (AGENTS.md rule 8). Uses Web Crypto so this
// file also works in the browser bundle.

export interface Clock {
  now(): Date;
}

export const systemClock: Clock = { now: () => new Date() };

/** Short prefixes keep ids readable in logs: usr_, tok_, crt_, ord_, evt_, cnv_, msg_. */
/** `grp` and `gmb` are B4 group orders and group members. */
export type IdPrefix = 'usr' | 'tok' | 'crt' | 'ord' | 'evt' | 'cnv' | 'msg' | 'call' | 'grp' | 'gmb';

export interface IdGenerator {
  /** Opaque unique id with a readable prefix, e.g. "ord_3f2a...". */
  id(prefix: IdPrefix): string;
  /** `cnf_` + 128 random bits as 32 hex characters (LLD 6). */
  confirmationId(): string;
  /** A new secret token, `twg_` + 256 random bits (base64url). Store only its SHA-256 hash. */
  token(): string;
}

const hex = (bytes: Uint8Array) => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

export const randomIds: IdGenerator = {
  id: (prefix) => `${prefix}_${hex(random(12))}`,
  confirmationId: () => `${CONFIRMATION_ID_PREFIX}${hex(random(16))}`,
  token: () => `${TOKEN_PREFIX}${base64url(random(32))}`,
};

/** Deterministic clock for tests. */
export class FakeClock implements Clock {
  private t: number;
  constructor(start: Date | string | number = '2026-01-01T12:00:00.000Z') {
    this.t = new Date(start).getTime();
  }
  now(): Date {
    return new Date(this.t);
  }
  set(to: Date | string | number): void {
    this.t = new Date(to).getTime();
  }
  advanceSeconds(s: number): void {
    this.t += s * 1000;
  }
  advanceMinutes(m: number): void {
    this.advanceSeconds(m * 60);
  }
}

/** Deterministic ids for tests: "ord_000001", "cnf_000...0002" (still 32 hex chars), "twg_test_3". */
export class SequentialIds implements IdGenerator {
  private n = 0;
  id(prefix: IdPrefix): string {
    return `${prefix}_${String(++this.n).padStart(6, '0')}`;
  }
  confirmationId(): string {
    return `${CONFIRMATION_ID_PREFIX}${(++this.n).toString(16).padStart(32, '0')}`;
  }
  token(): string {
    return `${TOKEN_PREFIX}test_${++this.n}`;
  }
}
