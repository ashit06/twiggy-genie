import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DIETS, ErrorBodySchema, EvalTokenResponseSchema, FakeClock, unwrap } from '@twiggy/contracts';
import type { DbHandle } from '@twiggy/db';
import { createApp } from '../../app';
import type { Container } from '../../container';
import { RATE_LIMITS } from '../auth/rate-limit';
import { createLaneAContainer } from '../auth/test-container';
import { prepareEvalBody } from './index';

let container: Container;
let handle: DbHandle;
let clock: FakeClock;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  clock = new FakeClock('2026-03-01T10:00:00.000Z');
  ({ container, handle } = await createLaneAContainer({ clock }));
  app = createApp(container);
});
afterAll(async () => {
  await handle?.close();
});

let n = 0;
function evalToken(body: unknown, headers: Record<string, string> = {}, env?: unknown) {
  return app.request(
    '/api/eval/token',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': `192.0.2.${++n % 250}`, ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    },
    env,
  );
}

async function tokenProfile(res: Response) {
  expect(res.status).toBe(200);
  const { token } = EvalTokenResponseSchema.parse(await res.json());
  const ctx = unwrap(await container.auth.authenticate(token, ['eval']));
  return { token, userId: ctx.userId, profile: unwrap(await container.profile.get(ctx.userId)) };
}

describe('POST /api/eval/token (LLD 4.1)', () => {
  it('answers 200 {"token":"twg_..."} with only the token, and no caching', async () => {
    const res = await evalToken({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 300 });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const body = (await res.json()) as Record<string, unknown>;
    expect(Object.keys(body)).toEqual(['token']);
    expect(body.token).toMatch(/^twg_[A-Za-z0-9_-]{43}$/);
  });

  it('the same body twice gives two different users', async () => {
    const body = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 300 };
    const a = await tokenProfile(await evalToken(body));
    const b = await tokenProfile(await evalToken(body));
    expect(a.userId).not.toBe(b.userId);
    expect(a.token).not.toBe(b.token);
    expect(a.profile).toMatchObject({ diet: 'veg', allergens: ['peanut'], budget: 300, address: { city: 'Bengaluru' } });
    expect(b.profile).toMatchObject({ diet: 'veg', allergens: ['peanut'], budget: 300, address: { city: 'Bengaluru' } });
  });

  it.each(DIETS)('diet %s works', async (diet) => {
    expect((await tokenProfile(await evalToken({ diet }))).profile.diet).toBe(diet);
  });

  it('T30: vegetarian in Bangalore is a veg user in Bengaluru', async () => {
    const { profile } = await tokenProfile(await evalToken({ diet: 'vegetarian', city: 'Bangalore' }));
    expect(profile).toMatchObject({ diet: 'veg', address: { city: 'Bengaluru', text: 'Bengaluru city centre' } });
  });

  it.each([
    [{ diet: 'non-veg', city: 'bombay' }, 'nonveg', 'Mumbai'],
    [{ diet: 'NON_VEG', city: 'New Delhi' }, 'nonveg', 'Delhi'],
    [{ diet: 'pure veg', city: 'hyd' }, 'veg', 'Hyderabad'],
    [{ diet: 'Eggitarian', city: 'Madras' }, 'eggetarian', 'Chennai'],
    [{ diet: '  egg ', city: ' blr ' }, 'eggetarian', 'Bengaluru'],
  ])('aliases %j -> %s in %s', async (body, diet, city) => {
    const { profile } = await tokenProfile(await evalToken(body));
    expect(profile.diet).toBe(diet);
    expect(profile.address.city).toBe(city);
  });

  it('missing optional fields: no allergens, Bengaluru, no budget', async () => {
    for (const body of [{ diet: 'jain' }, { diet: 'jain', allergens: null, city: null, budget: null }, { diet: 'jain', city: '' }]) {
      const { profile } = await tokenProfile(await evalToken(body));
      expect(profile).toMatchObject({ diet: 'jain', allergens: [], custom_allergens: [], budget: null, address: { city: 'Bengaluru' } });
    }
  });

  it('accepts allergens as one comma string and budget as a numeric string', async () => {
    const { profile } = await tokenProfile(await evalToken({ diet: 'veg', allergens: 'peanut, milk', budget: '300' }));
    expect(profile).toMatchObject({ allergens: ['dairy', 'peanut'], budget: 300 });
  });

  it('accepts a JSON body sent without a JSON content type (curl -d)', async () => {
    const res = await app.request('/api/eval/token', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': '192.0.2.251' },
      body: '{"diet":"veg"}',
    });
    expect(res.status).toBe(200);
  });

  it.each([
    [{ diet: 'vegan' }, 'UNKNOWN_DIET'],
    [{ diet: 'pescatarian', city: 'Pune' }, 'UNKNOWN_DIET'],
    [{ diet: 'veg', city: 'Kolkata' }, 'UNKNOWN_CITY'],
    [{ diet: 'veg', budget: 0 }, 'VALIDATION_ERROR'],
    [{ diet: 'veg', budget: -100 }, 'VALIDATION_ERROR'],
    [{ diet: 'veg', budget: 299.5 }, 'VALIDATION_ERROR'],
    [{ diet: 'veg', budget: 'cheap' }, 'VALIDATION_ERROR'],
    [{ diet: 'veg', allergens: [1, 2] }, 'VALIDATION_ERROR'],
    [{}, 'VALIDATION_ERROR'],
    ['', 'VALIDATION_ERROR'],
    ['{"diet":', 'VALIDATION_ERROR'],
    ['[]', 'VALIDATION_ERROR'],
  ])('%j -> 400 %s and no user', async (body, code) => {
    const res = await evalToken(body);
    expect(res.status).toBe(400);
    expect(ErrorBodySchema.parse(await res.json()).error.code).toBe(code);
  });

  it('an out-of-range budget is 400 VALIDATION_ERROR and a NUL in an allergen still blocks it, never 500', async () => {
    for (const budget of [99999999999, 2147483648, '3000000000']) {
      const res = await evalToken({ diet: 'veg', budget });
      expect(res.status, String(budget)).toBe(400);
      expect(ErrorBodySchema.parse(await res.json()).error.code).toBe('VALIDATION_ERROR');
    }
    const { profile } = await tokenProfile(await evalToken({ diet: 'veg', allergens: ['pea\u0000nut'] }));
    expect(profile).toMatchObject({ allergens: ['peanut'], custom_allergens: [] });
  });

  it('a grader can create 50 tokens at once from one IP', async () => {
    const ip = '198.51.100.50';
    const results = await Promise.all(Array.from({ length: 50 }, () => evalToken({ diet: 'veg' }, { 'x-forwarded-for': ip })));
    expect(results.map((r) => r.status)).toEqual(Array(50).fill(200));
    const tokens = new Set(await Promise.all(results.map(async (r) => ((await r.json()) as { token: string }).token)));
    expect(tokens.size).toBe(50);
  });

  it('sustains at least 300 tokens a minute from one IP after the burst', () => {
    expect(RATE_LIMITS.evalToken.capacity).toBeGreaterThanOrEqual(300);
    expect(RATE_LIMITS.evalToken.refillPerSecond * 60).toBeGreaterThanOrEqual(300);
  });

  it('is rate limited per IP beyond the burst, with 429 and Retry-After', async () => {
    const ip = '198.51.100.99';
    // Spend the bucket with invalid bodies: they are counted but create nobody.
    for (let i = 0; i < RATE_LIMITS.evalToken.capacity; i++) await evalToken({}, { 'x-forwarded-for': ip });
    const limited = await evalToken({ diet: 'veg' }, { 'x-forwarded-for': ip });
    expect(limited.status).toBe(429);
    expect(ErrorBodySchema.parse(await limited.json()).error.code).toBe('RATE_LIMITED');
    expect(limited.headers.get('retry-after')).toBe('1');
    // another IP is not affected
    expect((await evalToken({ diet: 'veg' }, { 'x-forwarded-for': '198.51.100.100' })).status).toBe(200);
  });

  it('a forged X-Forwarded-For from a public address does not dodge the limit', async () => {
    const env = { incoming: { socket: { remoteAddress: '8.8.4.4', remotePort: 1234, remoteFamily: 'IPv4' } } };
    for (let i = 0; i < RATE_LIMITS.evalToken.capacity; i++) await evalToken({}, { 'x-forwarded-for': `10.0.0.${i % 250}` }, env);
    expect((await evalToken({ diet: 'veg' }, { 'x-forwarded-for': '10.9.9.9' }, env)).status).toBe(429);
    // behind a private proxy, the rightmost forwarded address is the client
    const proxy = { incoming: { socket: { remoteAddress: '10.1.2.3', remotePort: 1, remoteFamily: 'IPv4' } } };
    expect((await evalToken({ diet: 'veg' }, { 'x-forwarded-for': '8.8.4.4, 198.51.100.200' }, proxy)).status).toBe(200);
  });

  it('EVAL_TOKEN_ENABLED=false -> 404 FEATURE_DISABLED', async () => {
    const off = await createLaneAContainer({ config: { evalTokenEnabled: false } });
    try {
      const res = await createApp(off.container).request('/api/eval/token', { method: 'POST', body: '{"diet":"veg"}' });
      expect(res.status).toBe(404);
      expect(ErrorBodySchema.parse(await res.json()).error.code).toBe('FEATURE_DISABLED');
    } finally {
      await off.handle.close();
    }
  });

  it('the token works as a bearer token and is isolated from other users', async () => {
    const a = await tokenProfile(await evalToken({ diet: 'veg', allergens: ['peanut'] }));
    const b = await tokenProfile(await evalToken({ diet: 'nonveg' }));
    expect(a.profile.user_id).toBe(a.userId);
    expect(b.profile.user_id).toBe(b.userId);
    expect(b.profile.allergens).toEqual([]);
  });
});

describe('prepareEvalBody', () => {
  it('leaves canonical bodies alone and non-objects untouched', () => {
    expect(prepareEvalBody({ diet: 'veg', allergens: ['egg'], budget: 300 })).toEqual({ diet: 'veg', allergens: ['egg'], budget: 300 });
    expect(prepareEvalBody(null)).toBeNull();
    expect(prepareEvalBody([1])).toEqual([1]);
    expect(prepareEvalBody({ diet: 'veg', budget: '' })).toEqual({ diet: 'veg', budget: null });
    expect(prepareEvalBody({ diet: 'veg', budget: '12abc' })).toEqual({ diet: 'veg', budget: '12abc' });
  });
});

describe('eval token allergen caps (attack finding 4)', () => {
  it('refuses 1,000 custom allergens (within the body cap) with a clear VALIDATION_ERROR', async () => {
    const res = await evalToken({ diet: 'nonveg', allergens: Array.from({ length: 1000 }, (_, i) => `z${i}`) });
    expect(res.status).toBe(400);
    const body = ErrorBodySchema.parse(await res.json());
    expect(body.error).toMatchObject({ code: 'VALIDATION_ERROR', details: { field: 'allergens', max_entries: 30 } });
    expect(body.error.message).toMatch(/at most 30/);
  });

  it('accepts 30 entries and Hindi words that map to canonical allergens', async () => {
    const thirty = Array.from({ length: 30 }, (_, i) => `zq${i}`);
    expect((await evalToken({ diet: 'veg', allergens: thirty })).status).toBe(200);
    const { profile } = await tokenProfile(await evalToken({ diet: 'veg', allergens: ['moongfali', 'doodh', 'gehun'] }));
    expect(profile).toMatchObject({ allergens: ['dairy', 'gluten', 'peanut'], custom_allergens: [] });
  });
});
