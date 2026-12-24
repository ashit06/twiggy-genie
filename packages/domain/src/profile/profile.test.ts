import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CITY_CENTRE, FakeClock, randomIds, unwrap, type AuthService, type ProfileService } from '@twiggy/contracts';
import type { DbHandle } from '@twiggy/db';
import { createTestDb } from '@twiggy/db/testing';
import { createAuthService, TEST_SCRYPT_PARAMS } from '../auth';
import { createProfileService } from './index';

let handle: DbHandle;
let auth: AuthService;
let profiles: ProfileService;
const clock = new FakeClock('2026-03-01T10:00:00.000Z');

beforeAll(async () => {
  handle = await createTestDb();
  auth = createAuthService({ db: handle.db, clock, ids: randomIds, scrypt: TEST_SCRYPT_PARAMS });
  profiles = createProfileService({ db: handle.db, clock });
});
afterAll(async () => {
  await handle?.close();
});

const newUser = async (body: Parameters<AuthService['createEvalToken']>[0] = { diet: 'veg' }) =>
  unwrap(await auth.createEvalToken(body)).userId;

describe('ProfileService', () => {
  it('get returns the profile; unknown users are UNAUTHORIZED', async () => {
    const id = await newUser({ diet: 'jain', allergens: ['dairy'], city: 'Pune', budget: 250 });
    expect(unwrap(await profiles.get(id))).toEqual({
      user_id: id,
      diet: 'jain',
      allergens: ['dairy'],
      custom_allergens: [],
      budget: 250,
      address: { text: 'Pune city centre', city: 'Pune', lat: CITY_CENTRE.Pune[0], lng: CITY_CENTRE.Pune[1] },
      updated_at: '2026-03-01T10:00:00.000Z',
    });
    expect(await profiles.get('usr_missing')).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } });
    expect(await profiles.summary('usr_missing')).toMatchObject({ ok: false, error: { code: 'UNAUTHORIZED' } });
  });

  it('update normalises aliases and keeps omitted fields', async () => {
    const id = await newUser({ diet: 'veg', allergens: ['peanut'], budget: 300 });
    clock.advanceMinutes(1);
    const p = unwrap(await profiles.update(id, { diet: 'Eggitarian', allergens: ['Soya', 'seafood'] }));
    expect(p).toMatchObject({ diet: 'eggetarian', allergens: ['soy', 'shellfish'], custom_allergens: ['fish'], budget: 300 });
    expect(p.updated_at).toBe('2026-03-01T10:01:00.000Z');
    expect(unwrap(await profiles.get(id))).toEqual(p);
  });

  it('a new city moves the address to its centre unless address fields say otherwise', async () => {
    const id = await newUser();
    const moved = unwrap(await profiles.update(id, { city: 'Madras' }));
    expect(moved.address).toEqual({ text: 'Chennai city centre', city: 'Chennai', lat: CITY_CENTRE.Chennai[0], lng: CITY_CENTRE.Chennai[1] });
    const custom = unwrap(await profiles.update(id, { city: 'Hyd', address_text: ' 12 Road No. 1 ', lat: 17.4, lng: 78.45 }));
    expect(custom.address).toEqual({ text: '12 Road No. 1', city: 'Hyderabad', lat: 17.4, lng: 78.45 });
    // the same city again keeps the custom address
    expect(unwrap(await profiles.update(id, { city: 'hyderabad' })).address.text).toBe('12 Road No. 1');
  });

  it('budget can be cleared with null and must be whole rupees above 0', async () => {
    const id = await newUser({ diet: 'veg', budget: 300 });
    expect(unwrap(await profiles.update(id, { budget: null })).budget).toBeNull();
    for (const budget of [0, -1, 10.5]) {
      expect(await profiles.update(id, { budget })).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    }
  });

  it.each([
    [{ diet: 'vegan' }, 'UNKNOWN_DIET'],
    [{ city: 'Goa' }, 'UNKNOWN_CITY'],
    [{ lat: 100 }, 'VALIDATION_ERROR'],
    [{ lng: Number.NaN }, 'VALIDATION_ERROR'],
    [{ address_text: 'x'.repeat(301) }, 'VALIDATION_ERROR'],
  ])('rejects %j with %s and changes nothing', async (input, code) => {
    const id = await newUser({ diet: 'veg', allergens: ['egg'] });
    const before = unwrap(await profiles.get(id));
    expect(await profiles.update(id, input)).toMatchObject({ ok: false, error: { code } });
    expect(unwrap(await profiles.get(id))).toEqual(before);
  });

  it("isolation: updating one user's profile never touches another's", async () => {
    const a = await newUser({ diet: 'veg', allergens: ['peanut'] });
    const b = await newUser({ diet: 'veg', allergens: ['peanut'] });
    const bBefore = unwrap(await profiles.get(b));
    unwrap(await profiles.update(a, { diet: 'nonveg', allergens: [] }));
    expect(unwrap(await profiles.get(b))).toEqual(bBefore);
  });

  it('summary is the get_profile tool output', async () => {
    const id = await newUser({ diet: 'nonveg', allergens: ['fish'], city: 'Delhi', budget: 900 });
    expect(unwrap(await profiles.summary(id))).toEqual({
      diet: 'nonveg',
      allergens: [],
      custom_allergens: ['fish'],
      budget: 900,
      city: 'Delhi',
    });
  });
});

describe('address coordinates must lie in the profile city (attack finding 9)', () => {
  it('refuses Mumbai coordinates on a Bengaluru profile, keeps the old address', async () => {
    const id = await newUser({ diet: 'veg', city: 'Bengaluru' });
    const res = await profiles.update(id, { lat: 19.076, lng: 72.8777 });
    expect(res).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR', details: { city: 'Bengaluru' } } });
    expect(res.ok ? '' : res.error.message).toMatch(/km from Bengaluru city centre/);
    expect(unwrap(await profiles.get(id)).address).toMatchObject({ lat: CITY_CENTRE.Bengaluru[0], lng: CITY_CENTRE.Bengaluru[1] });
  });

  it('accepts a point inside the city, every city centre, and a city change with its own coordinates', async () => {
    const id = await newUser({ diet: 'veg', city: 'Bengaluru' });
    expect((await profiles.update(id, { lat: 12.93, lng: 77.62 })).ok).toBe(true);
    for (const city of Object.keys(CITY_CENTRE) as Array<keyof typeof CITY_CENTRE>) {
      const [lat, lng] = CITY_CENTRE[city];
      expect((await profiles.update(id, { city, lat, lng })).ok, city).toBe(true);
    }
    expect((await profiles.update(id, { city: 'Mumbai', lat: 19.076, lng: 72.8777 })).ok).toBe(true);
  });
});
