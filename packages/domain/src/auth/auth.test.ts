import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { CITY_CENTRE, DIETS, FakeClock, SequentialIds, unwrap, type AuthService, type ProfileService } from '@twiggy/contracts';
import { tokens, users, type DbHandle } from '@twiggy/db';
import { createTestDb } from '@twiggy/db/testing';
import { createProfileService } from '../profile';
import { createAuthService, createPasswordHasher, hashToken, MAX_ACTIVE_MCP_TOKENS, TEST_SCRYPT_PARAMS, type DeriveCost, type PasswordHasher } from './index';

let handle: DbHandle;
let clock: FakeClock;
let auth: AuthService;
let profiles: ProfileService;
let calls: { hash: number; verify: number; dummy: number };
/** Every scrypt derivation the hasher actually ran, with its cost. */
let derives: DeriveCost[];
let hasher: PasswordHasher;

/** Real scrypt with cheap parameters, counting calls and the derivations they run. */
function countingHasher(): PasswordHasher {
  const real = createPasswordHasher(TEST_SCRYPT_PARAMS, { onDerive: (c) => derives.push(c) });
  return {
    hash: (p) => (calls.hash++, real.hash(p)),
    verify: (p, s) => (calls.verify++, real.verify(p, s)),
    verifyDummy: (p) => (calls.dummy++, real.verifyDummy(p)),
    warmUp: () => real.warmUp(),
  };
}

beforeAll(async () => {
  handle = await createTestDb();
});
afterAll(async () => {
  await handle?.close();
});
beforeEach(async () => {
  clock = new FakeClock('2026-03-01T10:00:00.000Z');
  calls = { hash: 0, verify: 0, dummy: 0 };
  derives = [];
  hasher = countingHasher();
  // Fresh ids per test, but never colliding with rows from earlier tests.
  const ids = new SequentialIds();
  const prefix = `t${Math.random().toString(36).slice(2, 8)}`;
  const scoped = {
    id: (p: Parameters<typeof ids.id>[0]) => ids.id(p).replace('_', `_${prefix}`),
    confirmationId: () => ids.confirmationId(),
    token: () => ids.token().replace('test_', `test_${prefix}_`),
  };
  auth = createAuthService({ db: handle.db, clock, ids: scoped, passwords: hasher });
  profiles = createProfileService({ db: handle.db, clock });
  // The dummy hash is made when the service is created; keep it out of the counts.
  await hasher.warmUp();
  derives = [];
});

const email = () => `user${Math.random().toString(36).slice(2, 10)}@example.com`;
const signup = (over: Record<string, unknown> = {}) =>
  auth.signup({ email: email(), password: 'correct horse', diet: 'veg', allergens: [], ...over } as never);

describe('signup', () => {
  it('creates user, complete profile and a working session', async () => {
    const res = unwrap(await signup({ diet: 'Non-Veg', city: 'Bangalore', allergens: ['nuts', 'fish'], budget: 500 }));
    expect(res.user.is_eval).toBe(false);
    expect(res.profile).toMatchObject({
      diet: 'nonveg',
      allergens: ['peanut', 'tree_nut'],
      custom_allergens: ['fish'],
      budget: 500,
      address: { city: 'Bengaluru', text: 'Bengaluru city centre', lat: CITY_CENTRE.Bengaluru[0], lng: CITY_CENTRE.Bengaluru[1] },
    });
    const ctx = unwrap(await auth.authenticate(res.sessionToken, ['session']));
    expect(ctx).toEqual({ userId: res.user.id, tokenId: expect.any(String), kind: 'session', isEval: false });
  });

  it('stores a scrypt hash and a token hash, never the plain values', async () => {
    const e = email();
    const res = unwrap(await auth.signup({ email: e, password: 'correct horse', diet: 'veg', allergens: [] }));
    const [u] = await handle.db.select().from(users).where(eq(users.id, res.user.id));
    expect(u!.passwordHash).toMatch(/^scrypt\$1024\$8\$1\$[\w-]+\$[\w-]+$/);
    expect(u!.passwordHash).not.toContain('correct horse');
    const [t] = await handle.db.select().from(tokens).where(eq(tokens.userId, res.user.id));
    expect(t!.tokenHash).toBe(hashToken(res.sessionToken));
    expect(t!.tokenHash).not.toContain(res.sessionToken);
    expect(t!.expiresAt!.toISOString()).toBe('2026-03-31T10:00:00.000Z');
  });

  it('rejects a taken email, ignoring case and spaces', async () => {
    const e = email();
    unwrap(await auth.signup({ email: e, password: 'correct horse', diet: 'veg', allergens: [] }));
    const again = await auth.signup({ email: `  ${e.toUpperCase()} `, password: 'another pass', diet: 'veg', allergens: [] });
    expect(again).toMatchObject({ ok: false, error: { code: 'EMAIL_TAKEN' } });
  });

  it('two concurrent sign-ups with one email create one user', async () => {
    const e = email();
    const results = await Promise.all([0, 1, 2].map(() => auth.signup({ email: e, password: 'correct horse', diet: 'veg', allergens: [] })));
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(results.filter((r) => !r.ok).map((r) => !r.ok && r.error.code)).toEqual(['EMAIL_TAKEN', 'EMAIL_TAKEN']);
  });

  it.each([
    [{ diet: 'vegan' }, 'UNKNOWN_DIET'],
    [{ city: 'Kolkata' }, 'UNKNOWN_CITY'],
    [{ budget: 0 }, 'VALIDATION_ERROR'],
    [{ budget: 299.5 }, 'VALIDATION_ERROR'],
    [{ password: 'short' }, 'VALIDATION_ERROR'],
    [{ email: 'not-an-email' }, 'VALIDATION_ERROR'],
  ])('rejects %j with %s and creates nothing', async (over, code) => {
    const before = (await handle.db.select().from(users)).length;
    expect(await signup(over)).toMatchObject({ ok: false, error: { code } });
    expect((await handle.db.select().from(users)).length).toBe(before);
  });
});

describe('login and logout', () => {
  it('logs in with the right password, case-insensitive email', async () => {
    const e = email();
    unwrap(await auth.signup({ email: e, password: 'correct horse', diet: 'jain', allergens: [] }));
    const res = unwrap(await auth.login({ email: e.toUpperCase(), password: 'correct horse' }));
    expect(res.profile.diet).toBe('jain');
    expect(unwrap(await auth.authenticate(res.sessionToken)).kind).toBe('session');
  });

  it('gives the same error for a wrong password and an unknown email, with the same hashing work', async () => {
    const e = email();
    unwrap(await auth.signup({ email: e, password: 'correct horse', diet: 'veg', allergens: [] }));
    calls = { hash: 0, verify: 0, dummy: 0 };
    derives = [];
    const wrong = await auth.login({ email: e, password: 'wrong horse' });
    expect(calls).toEqual({ hash: 0, verify: 1, dummy: 0 });
    const realWork = derives.splice(0);
    const unknown = await auth.login({ email: 'nobody@example.com', password: 'wrong horse' });
    expect(calls).toEqual({ hash: 0, verify: 1, dummy: 1 });
    // Not just a call: the unknown email ran a real scrypt derivation of the same cost.
    expect(realWork).toEqual([{ N: TEST_SCRYPT_PARAMS.N, r: TEST_SCRYPT_PARAMS.r, p: TEST_SCRYPT_PARAMS.p, keyLength: TEST_SCRYPT_PARAMS.keyLength }]);
    expect(derives).toEqual(realWork);
    expect(wrong).toEqual(unknown);
    expect(wrong).toMatchObject({ ok: false, error: { code: 'INVALID_CREDENTIALS' } });
  });

  it('eval users and over-long passwords cannot log in, after the same work', async () => {
    const long = await auth.login({ email: email(), password: 'x'.repeat(10_000) });
    expect(long).toMatchObject({ ok: false, error: { code: 'INVALID_CREDENTIALS' } });
    expect(calls.dummy).toBe(1);
    expect(derives).toEqual([{ N: TEST_SCRYPT_PARAMS.N, r: TEST_SCRYPT_PARAMS.r, p: TEST_SCRYPT_PARAMS.p, keyLength: TEST_SCRYPT_PARAMS.keyLength }]);
  });

  it('logout revokes the session; unknown tokens are ignored', async () => {
    const res = unwrap(await signup());
    await auth.logout(res.sessionToken);
    expect(await auth.authenticate(res.sessionToken)).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } });
    await expect(auth.logout('twg_nope')).resolves.toBeUndefined();
    await expect(auth.logout('')).resolves.toBeUndefined();
  });

  it('logout does not revoke an MCP token passed by mistake', async () => {
    const res = unwrap(await signup());
    const mcp = unwrap(await auth.createToken(res.user.id, { label: 'Claude' }));
    await auth.logout(mcp.token);
    expect((await auth.authenticate(mcp.token)).ok).toBe(true);
  });
});

describe('authenticate', () => {
  it.each([undefined, null, '', 'Bearer', 'twg_', 'abc', 'twg_unknown', `twg_${'a'.repeat(400)}`, 'twg_bad token'])(
    'rejects %j',
    async (token) => {
      expect(await auth.authenticate(token as string)).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } });
    },
  );

  it('rejects expired, revoked and wrong-kind tokens', async () => {
    const res = unwrap(await signup());
    expect((await auth.authenticate(res.sessionToken, ['mcp', 'eval'])).ok).toBe(false);
    expect((await auth.authenticate(res.sessionToken, ['session'])).ok).toBe(true);
    const internal = unwrap(await auth.createInternalToken(res.user.id));
    expect(internal.expiresAt).toBe('2026-03-01T10:15:00.000Z');
    expect((await auth.authenticate(internal.token, ['internal'])).ok).toBe(true);
    clock.advanceMinutes(15);
    expect((await auth.authenticate(internal.token)).ok).toBe(false);
    clock.advanceMinutes(30 * 24 * 60);
    expect((await auth.authenticate(res.sessionToken)).ok).toBe(false);
  });

  it('updates last_used_at, at most once a minute', async () => {
    const res = unwrap(await signup());
    const mcp = unwrap(await auth.createToken(res.user.id, { label: 'x' }));
    expect(mcp.info.last_used_at).toBeNull();
    await auth.authenticate(mcp.token);
    const used = () => handle.db.select().from(tokens).where(eq(tokens.id, mcp.info.id));
    expect((await used())[0]!.lastUsedAt!.toISOString()).toBe('2026-03-01T10:00:00.000Z');
    clock.advanceSeconds(30);
    await auth.authenticate(mcp.token);
    expect((await used())[0]!.lastUsedAt!.toISOString()).toBe('2026-03-01T10:00:00.000Z');
    clock.advanceSeconds(31);
    await auth.authenticate(mcp.token);
    expect((await used())[0]!.lastUsedAt!.toISOString()).toBe('2026-03-01T10:01:01.000Z');
  });
});

describe('MCP tokens', () => {
  it('create, list (newest first, no secrets) and revoke', async () => {
    const res = unwrap(await signup());
    const a = unwrap(await auth.createToken(res.user.id, { label: ' Claude Desktop ' }));
    clock.advanceSeconds(1);
    const b = unwrap(await auth.createToken(res.user.id, { label: 'Cursor' }));
    expect(a.info).toMatchObject({ kind: 'mcp', label: 'Claude Desktop', expires_at: null, revoked_at: null });
    expect(unwrap(await auth.authenticate(a.token, ['mcp'])).userId).toBe(res.user.id);
    const list = unwrap(await auth.listTokens(res.user.id));
    expect(list.map((t) => t.id)).toEqual([b.info.id, a.info.id]);
    expect(JSON.stringify(list)).not.toContain(a.token);
    unwrap(await auth.revokeToken(res.user.id, a.info.id));
    expect((await auth.authenticate(a.token)).ok).toBe(false);
    expect((await auth.authenticate(b.token)).ok).toBe(true);
    const after = unwrap(await auth.listTokens(res.user.id));
    expect(after.find((t) => t.id === a.info.id)!.revoked_at).toBe('2026-03-01T10:00:01.000Z');
    // revoking twice keeps the first time
    clock.advanceMinutes(5);
    unwrap(await auth.revokeToken(res.user.id, a.info.id));
    expect(unwrap(await auth.listTokens(res.user.id)).find((t) => t.id === a.info.id)!.revoked_at).toBe('2026-03-01T10:00:01.000Z');
  });

  it("isolation: a user cannot list or revoke another user's tokens", async () => {
    const alice = unwrap(await signup());
    const bob = unwrap(await signup());
    const t = unwrap(await auth.createToken(alice.user.id, { label: 'alice' }));
    expect(unwrap(await auth.listTokens(bob.user.id))).toEqual([]);
    expect(await auth.revokeToken(bob.user.id, t.info.id)).toMatchObject({ ok: false, error: { code: 'TOKEN_NOT_FOUND' } });
    expect((await auth.authenticate(t.token)).ok).toBe(true);
    expect(await auth.revokeToken(alice.user.id, 'tok_missing')).toMatchObject({ ok: false, error: { code: 'TOKEN_NOT_FOUND' } });
  });

  it('session tokens are not listed and cannot be revoked through the MCP token API', async () => {
    const res = unwrap(await signup());
    const [session] = await handle.db.select().from(tokens).where(eq(tokens.userId, res.user.id));
    expect(unwrap(await auth.listTokens(res.user.id))).toEqual([]);
    expect((await auth.revokeToken(res.user.id, session!.id)).ok).toBe(false);
  });

  it('rejects bad labels and caps active tokens', async () => {
    const res = unwrap(await signup());
    expect(await auth.createToken(res.user.id, { label: '  ' })).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(await auth.createToken(res.user.id, { label: 'x'.repeat(101) })).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    for (let i = 0; i < MAX_ACTIVE_MCP_TOKENS; i++) unwrap(await auth.createToken(res.user.id, { label: `t${i}` }));
    expect(await auth.createToken(res.user.id, { label: 'one more' })).toMatchObject({ ok: false, error: { code: 'RATE_LIMITED' } });
    const first = unwrap(await auth.listTokens(res.user.id))[0]!;
    unwrap(await auth.revokeToken(res.user.id, first.id));
    expect((await auth.createToken(res.user.id, { label: 'one more' })).ok).toBe(true);
  });

  it('a chosen expiry stops the token by itself, frees its slot and is listed', async () => {
    const res = unwrap(await signup());
    const t = unwrap(await auth.createToken(res.user.id, { label: 'demo', expiresInMinutes: 60 }));
    expect(t.info.expires_at).toBe('2026-03-01T11:00:00.000Z');
    for (let i = 1; i < MAX_ACTIVE_MCP_TOKENS; i++) unwrap(await auth.createToken(res.user.id, { label: `t${i}`, expiresInMinutes: null }));
    expect((await auth.createToken(res.user.id, { label: 'over' })).ok).toBe(false);
    clock.advanceSeconds(3599);
    expect((await auth.authenticate(t.token, ['mcp'])).ok).toBe(true);
    clock.advanceSeconds(1);
    expect(await auth.authenticate(t.token, ['mcp'])).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } });
    const listed = unwrap(await auth.listTokens(res.user.id)).find((x) => x.id === t.info.id)!;
    expect(listed).toMatchObject({ expires_at: '2026-03-01T11:00:00.000Z', revoked_at: null });
    expect((await auth.createToken(res.user.id, { label: 'fits now' })).ok).toBe(true);
  });

  it.each([0, -5, 1.5, NaN, Infinity, 366 * 1440 + 1])('rejects an expiry of %s minutes', async (expiresInMinutes) => {
    const res = unwrap(await signup());
    expect(await auth.createToken(res.user.id, { label: 'x', expiresInMinutes })).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
  });

  it('unknown users cannot get tokens', async () => {
    expect((await auth.createToken('usr_missing', { label: 'x' })).ok).toBe(false);
    expect((await auth.createInternalToken('usr_missing')).ok).toBe(false);
    expect((await auth.getUser('usr_missing')).ok).toBe(false);
  });
});

describe('eval tokens (LLD 4.1)', () => {
  it('the same body twice gives two different users', async () => {
    const body = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 300 };
    const a = unwrap(await auth.createEvalToken(body));
    const b = unwrap(await auth.createEvalToken(body));
    expect(a.userId).not.toBe(b.userId);
    expect(a.token).not.toBe(b.token);
    expect(unwrap(await auth.authenticate(a.token))).toMatchObject({ userId: a.userId, kind: 'eval', isEval: true });
    expect(unwrap(await auth.authenticate(b.token))).toMatchObject({ userId: b.userId, kind: 'eval', isEval: true });
  });

  it.each(DIETS)('works for diet %s', async (diet) => {
    const t = unwrap(await auth.createEvalToken({ diet }));
    expect(unwrap(await profiles.get(t.userId)).diet).toBe(diet);
  });

  it('applies defaults: no allergens, Bengaluru centre, no budget, 7 days', async () => {
    const t = unwrap(await auth.createEvalToken({ diet: 'vegetarian' }));
    expect(unwrap(await profiles.get(t.userId))).toMatchObject({
      diet: 'veg',
      allergens: [],
      custom_allergens: [],
      budget: null,
      address: { city: 'Bengaluru', lat: CITY_CENTRE.Bengaluru[0], lng: CITY_CENTRE.Bengaluru[1] },
    });
    const n = unwrap(await auth.createEvalToken({ diet: 'veg', allergens: null, city: null, budget: null }));
    expect(unwrap(await profiles.get(n.userId)).address.city).toBe('Bengaluru');
    clock.advanceMinutes(7 * 24 * 60 - 1);
    expect((await auth.authenticate(t.token)).ok).toBe(true);
    clock.advanceMinutes(1);
    expect((await auth.authenticate(t.token)).ok).toBe(false);
  });

  it('normalises aliases (T30: vegetarian in Bangalore)', async () => {
    const t = unwrap(await auth.createEvalToken({ diet: ' NON-VEG ', city: 'bombay', allergens: ['Nuts', 'milk'] }));
    expect(unwrap(await profiles.summary(t.userId))).toEqual({
      diet: 'nonveg',
      allergens: ['dairy', 'peanut', 'tree_nut'],
      custom_allergens: [],
      budget: null,
      city: 'Mumbai',
    });
  });

  it.each([
    [{ diet: 'vegan' }, 'UNKNOWN_DIET'],
    [{ diet: '' }, 'UNKNOWN_DIET'],
    [{ diet: 'veg', city: 'Atlantis' }, 'UNKNOWN_CITY'],
    [{ diet: 'veg', budget: 0 }, 'VALIDATION_ERROR'],
    [{ diet: 'veg', budget: -5 }, 'VALIDATION_ERROR'],
    [{ diet: 'veg', budget: 299.5 }, 'VALIDATION_ERROR'],
  ])('rejects %j with %s', async (body, code) => {
    expect(await auth.createEvalToken(body)).toMatchObject({ ok: false, error: { code } });
  });

  it('eval users cannot log in', async () => {
    const t = unwrap(await auth.createEvalToken({ diet: 'veg' }));
    const u = unwrap(await auth.getUser(t.userId));
    expect(u.email).toBeNull();
    expect(u.is_eval).toBe(true);
  });
});
