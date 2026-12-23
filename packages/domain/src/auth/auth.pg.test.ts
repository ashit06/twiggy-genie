import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeClock, randomIds, unwrap, type AuthService, type ProfileService } from '@twiggy/contracts';
import type { DbHandle } from '@twiggy/db';
import { createPgTestDb } from '@twiggy/db/testing';
import { createProfileService } from '../profile';
import { createAuthService, MAX_ACTIVE_MCP_TOKENS, TEST_SCRYPT_PARAMS } from './index';

// Real Postgres, separate connections: races PGlite cannot show.

let handle: DbHandle;
let auth: AuthService;
let profiles: ProfileService;
const clock = new FakeClock('2026-03-01T10:00:00.000Z');

beforeAll(async () => {
  handle = await createPgTestDb();
  auth = createAuthService({ db: handle.db, clock, ids: randomIds, scrypt: TEST_SCRYPT_PARAMS });
  profiles = createProfileService({ db: handle.db, clock });
});
afterAll(async () => {
  await handle?.close();
});

describe('auth on real Postgres', () => {
  it('10 concurrent sign-ups with one email create exactly one user', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, () => auth.signup({ email: 'race@example.com', password: 'correct horse', diet: 'veg', allergens: [] })),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect(new Set(results.filter((r) => !r.ok).map((r) => (!r.ok ? r.error.code : '')))).toEqual(new Set(['EMAIL_TAKEN']));
  });

  it('concurrent token creation never passes the active-token cap', async () => {
    const user = unwrap(await auth.signup({ email: 'cap@example.com', password: 'correct horse', diet: 'veg', allergens: [] })).user;
    const results = await Promise.all(Array.from({ length: MAX_ACTIVE_MCP_TOKENS + 10 }, (_, i) => auth.createToken(user.id, { label: `t${i}` })));
    expect(results.filter((r) => r.ok)).toHaveLength(MAX_ACTIVE_MCP_TOKENS);
  });

  it('login, authenticate, revoke and expiry work with node-postgres timestamps', async () => {
    unwrap(await auth.signup({ email: 'flow@example.com', password: 'correct horse', diet: 'jain', allergens: ['milk'] }));
    const s = unwrap(await auth.login({ email: 'FLOW@example.com', password: 'correct horse' }));
    expect(unwrap(await auth.authenticate(s.sessionToken, ['session'])).userId).toBe(s.user.id);
    const t = unwrap(await auth.createToken(s.user.id, { label: 'x' }));
    unwrap(await auth.revokeToken(s.user.id, t.info.id));
    expect((await auth.authenticate(t.token)).ok).toBe(false);
    const listed = unwrap(await auth.listTokens(s.user.id))[0]!;
    expect(listed.revoked_at).toBe('2026-03-01T10:00:00.000Z');
    const e = unwrap(await auth.createEvalToken({ diet: 'veg', city: 'Pune' }));
    expect(unwrap(await profiles.get(e.userId)).address.city).toBe('Pune');
  });

  it('concurrent profile updates serialise on the row', async () => {
    const e = unwrap(await auth.createEvalToken({ diet: 'veg' }));
    await Promise.all([
      profiles.update(e.userId, { allergens: ['peanut'] }),
      profiles.update(e.userId, { budget: 500 }),
      profiles.update(e.userId, { city: 'Delhi' }),
    ]);
    expect(unwrap(await profiles.get(e.userId))).toMatchObject({ allergens: ['peanut'], budget: 500, address: { city: 'Delhi' } });
  });
});
