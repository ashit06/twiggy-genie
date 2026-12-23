import { randomBytes, scrypt as scryptCb, timingSafeEqual, type ScryptOptions } from 'node:crypto';

// Password hashing with scrypt (node:crypto). Stored format:
//   scrypt$<N>$<r>$<p>$<salt base64url>$<hash base64url>
// Parameters travel with each hash, so they can be raised later without
// breaking old hashes.

export interface ScryptParams {
  /** CPU/memory cost, a power of two. */
  N: number;
  r: number;
  p: number;
  keyLength: number;
  saltLength: number;
}

/**
 * OWASP Password Storage Cheat Sheet option "N=2^15, r=8, p=3": 32 MiB of
 * memory per hash, roughly 100-200 ms on a laptop core.
 */
export const DEFAULT_SCRYPT_PARAMS: ScryptParams = { N: 2 ** 15, r: 8, p: 3, keyLength: 32, saltLength: 16 };

/** Cheap parameters for tests only. */
export const TEST_SCRYPT_PARAMS: ScryptParams = { N: 2 ** 10, r: 8, p: 1, keyLength: 32, saltLength: 16 };

/** Bounds a stored hash must respect before we spend work on it. */
const MAX_N = 2 ** 20;
const MAX_R = 32;
const MAX_P = 16;

/** Concurrent scrypt calls; each holds 128*N*r bytes. Keeps memory bounded under a burst of logins. */
const MAX_CONCURRENT = 4;

function scrypt(password: string, salt: Buffer, params: Pick<ScryptParams, 'N' | 'r' | 'p' | 'keyLength'>): Promise<Buffer> {
  const options: ScryptOptions = {
    N: params.N,
    r: params.r,
    p: params.p,
    maxmem: 128 * params.N * params.r * 2 + 1024 * 1024,
  };
  return new Promise((resolve, reject) => {
    scryptCb(password.normalize('NFC'), salt, params.keyLength, options, (error, key) => (error ? reject(error) : resolve(key)));
  });
}

/** A tiny semaphore so a login burst cannot allocate unbounded scrypt memory. */
class Limiter {
  private active = 0;
  private readonly queue: (() => void)[] = [];
  constructor(private readonly max: number) {}
  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) await new Promise<void>((resolve) => this.queue.push(resolve));
    this.active++;
    try {
      return await fn();
    } finally {
      this.active--;
      this.queue.shift()?.();
    }
  }
}

const b64 = (buf: Buffer) => buf.toString('base64url');

interface ParsedHash {
  N: number;
  r: number;
  p: number;
  salt: Buffer;
  hash: Buffer;
}

function parse(stored: string): ParsedHash | null {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [N, r, p] = [Number(parts[1]), Number(parts[2]), Number(parts[3])];
  if (![N, r, p].every(Number.isSafeInteger)) return null;
  if (N < 2 || N > MAX_N || (N & (N - 1)) !== 0 || r < 1 || r > MAX_R || p < 1 || p > MAX_P) return null;
  const salt = Buffer.from(parts[4]!, 'base64url');
  const hash = Buffer.from(parts[5]!, 'base64url');
  if (salt.length < 8 || hash.length < 16 || hash.length > 128) return null;
  return { N, r, p, salt, hash };
}

export interface PasswordHasher {
  hash(password: string): Promise<string>;
  /** Constant-time comparison. False for a malformed stored hash. */
  verify(password: string, stored: string): Promise<boolean>;
  /**
   * Same work as a real verify, always false. Used for unknown emails so a
   * login does not reveal whether the account exists by its timing.
   */
  verifyDummy(password: string): Promise<false>;
  /** Compute the dummy hash ahead of the first unknown-email login. */
  warmUp(): Promise<void>;
}

/** The cost of one scrypt derivation, reported to `onDerive`. */
export interface DeriveCost {
  N: number;
  r: number;
  p: number;
  keyLength: number;
}

export interface PasswordHasherOptions {
  /**
   * Called after every scrypt derivation with its cost. Lets tests prove that
   * the dummy check for an unknown email does the same work as a real one.
   */
  onDerive?: (cost: DeriveCost) => void;
}

export function createPasswordHasher(params: ScryptParams = DEFAULT_SCRYPT_PARAMS, options: PasswordHasherOptions = {}): PasswordHasher {
  const limiter = new Limiter(MAX_CONCURRENT);
  const derive = async (password: string, salt: Buffer, cost: DeriveCost) => {
    const key = await scrypt(password, salt, cost);
    options.onDerive?.({ N: cost.N, r: cost.r, p: cost.p, keyLength: cost.keyLength });
    return key;
  };
  let dummy: Promise<string> | null = null;
  const dummyHash = () => (dummy ??= hash(randomBytes(32).toString('base64url')));

  const hash = (password: string) =>
    limiter.run(async () => {
      const salt = randomBytes(params.saltLength);
      const key = await derive(password, salt, params);
      return `scrypt$${params.N}$${params.r}$${params.p}$${b64(salt)}$${b64(key)}`;
    });

  const verify = async (password: string, stored: string) => {
    const parsed = parse(stored);
    if (!parsed) return false;
    const key = await limiter.run(() =>
      derive(password, parsed.salt, { N: parsed.N, r: parsed.r, p: parsed.p, keyLength: parsed.hash.length }),
    );
    return key.length === parsed.hash.length && timingSafeEqual(key, parsed.hash);
  };

  return {
    hash,
    verify,
    async verifyDummy(password: string) {
      await verify(password, await dummyHash());
      return false;
    },
    async warmUp() {
      await dummyHash();
    },
  };
}
