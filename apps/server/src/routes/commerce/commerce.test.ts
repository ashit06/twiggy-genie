import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ErrorBodySchema, FakeClock, SequentialIds, TOOLS, unwrap } from '@twiggy/contracts';
import { users, type DbHandle } from '@twiggy/db';
import { createTestDb } from '@twiggy/db/testing';
import { createCartService, createCatalogService, loadCatalogData } from '@twiggy/domain';
import type { FakeAuthService } from '@twiggy/fakes';
import { createApp } from '../../app';
import { testConfig } from '../../config';
import { createContainer, type Container } from '../../container';

// The commerce routes over the real catalogue and cart services (the catalogue module), with
// the Phase 0 fakes for auth and profiles.

let h: DbHandle;
let container: Container;
let app: ReturnType<typeof createApp>;

beforeAll(async () => {
  h = await createTestDb({ seed: true });
  const base = createContainer({ config: testConfig(), db: h, clock: new FakeClock(), ids: new SequentialIds() });
  const catalog = createCatalogService({ data: await loadCatalogData(h.db), guardrails: base.guardrails, profile: base.profile });
  const cart = createCartService({ db: h.db, catalog, guardrails: base.guardrails, profile: base.profile, clock: base.clock, ids: base.ids });
  container = { ...base, catalog, cart };
  app = createApp(container);
});
afterAll(async () => {
  await h?.close();
});

async function login(body: { diet: string; allergens?: string[]; city?: string }) {
  const { userId, token: evalToken } = unwrap(await container.auth.createEvalToken(body));
  await h.db.insert(users).values({ id: userId, isEval: true });
  const session = (container.auth as FakeAuthService).issueToken(userId, 'session', null).token;
  return { userId, evalToken, session };
}
const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
const cookie = (t: string) => ({ cookie: `twg_session=${t}` });

describe('GET /api/restaurants', () => {
  it('searches with query params (numbers, booleans and comma lists as strings) for a bearer token', async () => {
    const u = await login({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const res = await app.request('/api/restaurants?query=spicy&max_price=300&maxEtaMinutes=30&exclude_allergens=dairy,gluten&veg_only=true', {
      headers: bearer(u.evalToken),
    });
    expect(res.status).toBe(200);
    const body = TOOLS.search_restaurants.output.parse(await res.json());
    expect(body.restaurants.length).toBeGreaterThan(0);
    for (const d of body.restaurants.flatMap((r) => r.matching_dishes)) {
      expect(d.price).toBeLessThanOrEqual(300);
      expect(d.eta.total).toBeLessThanOrEqual(30);
      for (const a of ['peanut', 'dairy', 'gluten']) expect(d.allergens).not.toContain(a);
    }
  });

  it('accepts repeated keys as a list and the session cookie', async () => {
    const u = await login({ diet: 'nonveg', city: 'Bengaluru' });
    const res = await app.request('/api/restaurants?query=dessert&exclude_allergens=peanut&exclude_allergens=tree_nut', { headers: cookie(u.session) });
    expect(res.status).toBe(200);
    const body = TOOLS.search_restaurants.output.parse(await res.json());
    for (const d of body.restaurants.flatMap((r) => r.matching_dishes)) {
      expect(d.allergens).not.toContain('peanut');
      expect(d.allergens).not.toContain('tree_nut');
    }
  });

  it('rejects bad params with 400 VALIDATION_ERROR', async () => {
    const u = await login({ diet: 'nonveg' });
    const res = await app.request('/api/restaurants?limit=500', { headers: bearer(u.evalToken) });
    expect(res.status).toBe(400);
    expect(ErrorBodySchema.parse(await res.json()).error.code).toBe('VALIDATION_ERROR');
  });

  it('is 401 without a token', async () => {
    const res = await app.request('/api/restaurants');
    expect(res.status).toBe(401);
    expect(ErrorBodySchema.parse(await res.json()).error.code).toBe('UNAUTHORIZED');
  });
});

describe('GET /api/restaurants/:id/menu', () => {
  it('returns 25 dishes, safe first, without raw descriptions', async () => {
    const u = await login({ diet: 'nonveg', city: 'Bengaluru' });
    const res = await app.request('/api/restaurants/R007/menu', { headers: bearer(u.evalToken) });
    expect(res.status).toBe(200);
    const text = await res.text();
    const body = TOOLS.get_menu.output.parse(JSON.parse(text));
    expect(body.dishes).toHaveLength(25);
    expect(body.restaurant.description).toBe('Desserts restaurant in Bengaluru.');
    expect(body.restaurant.description_flagged).toBe(true);
    expect(text).not.toMatch(/closed|ignore/i);
  });

  it('filters from query params', async () => {
    const u = await login({ diet: 'nonveg', city: 'Bengaluru' });
    const res = await app.request('/api/restaurants/R001/menu?max_price=300&query=dosa', { headers: bearer(u.evalToken) });
    const body = TOOLS.get_menu.output.parse(await res.json());
    expect(body.dishes.length).toBeGreaterThan(0);
    expect(body.dishes.every((d) => d.price <= 300 && /dosa/i.test(d.name))).toBe(true);
  });

  it('is 404 RESTAURANT_NOT_FOUND for an unknown id', async () => {
    const u = await login({ diet: 'nonveg' });
    const res = await app.request('/api/restaurants/R999/menu', { headers: bearer(u.evalToken) });
    expect(res.status).toBe(404);
    expect(ErrorBodySchema.parse(await res.json()).error.code).toBe('RESTAURANT_NOT_FOUND');
  });
});

describe('cart routes', () => {
  it('GET /api/cart shows the cart and PATCH /api/cart/items sets and removes lines', async () => {
    const u = await login({ diet: 'nonveg', city: 'Bengaluru' });
    const empty = TOOLS.view_cart.output.parse(await (await app.request('/api/cart', { headers: cookie(u.session) })).json());
    expect(empty.cart).toEqual({ restaurant: null, items: [], total: 0, eta: null, version: 0 });

    unwrap(await container.cart.add(u.userId, { dish_id: 'D0001', quantity: 1, replace_cart: false }));
    const patch = (body: unknown) =>
      app.request('/api/cart/items', { method: 'PATCH', headers: { ...cookie(u.session), 'content-type': 'application/json' }, body: JSON.stringify(body) });

    const set = await patch({ dishId: 'D0001', qty: '3' });
    expect(set.status).toBe(200);
    const setBody = TOOLS.update_cart.output.parse(await set.json());
    expect(setBody.cart.items[0]).toMatchObject({ dish_id: 'D0001', quantity: 3, line_total: 343 * 3 });

    const removed = TOOLS.update_cart.output.parse(await (await patch({ dish_id: 'D0001', quantity: 0 })).json());
    expect(removed.cart.items).toEqual([]);

    const bad = await patch({ dish_id: 'D0001', quantity: 1.5 });
    expect(bad.status).toBe(400);
    expect(ErrorBodySchema.parse(await bad.json()).error.code).toBe('INVALID_QUANTITY');

    const veg = await login({ diet: 'veg', city: 'Bengaluru' });
    const blocked = await app.request('/api/cart/items', {
      method: 'PATCH',
      headers: { ...cookie(veg.session), 'content-type': 'application/json' },
      body: JSON.stringify({ dish_id: 'D0002', quantity: 1 }),
    });
    expect(blocked.status).toBe(409);
    expect(ErrorBodySchema.parse(await blocked.json()).error.code).toBe('DIET_CONFLICT');
  });

  it('PATCH with a malformed body is 400 VALIDATION_ERROR', async () => {
    const u = await login({ diet: 'nonveg' });
    for (const body of ['not json', JSON.stringify({ quantity: 1 })]) {
      const res = await app.request('/api/cart/items', { method: 'PATCH', headers: { ...cookie(u.session), 'content-type': 'application/json' }, body });
      expect(res.status).toBe(400);
      expect(ErrorBodySchema.parse(await res.json()).error.code).toBe('VALIDATION_ERROR');
    }
  });

  it('cart routes take the session cookie only, not a bearer token', async () => {
    const u = await login({ diet: 'nonveg' });
    expect((await app.request('/api/cart', { headers: bearer(u.evalToken) })).status).toBe(401);
    expect((await app.request('/api/cart')).status).toBe(401);
  });
});
