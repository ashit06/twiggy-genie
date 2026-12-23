import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { eq } from 'drizzle-orm';
import { FakeClock, SequentialIds, unwrap, type CartService, type Result } from '@twiggy/contracts';
import { carts, users, type DbHandle } from '@twiggy/db';
import { createPgTestDb } from '@twiggy/db/testing';
import { FakeGuardrailService } from '@twiggy/fakes';
import { createCatalogService, loadCatalogData } from '../catalog';
import { StaticProfiles } from '../catalog/testing';
import { createCartService } from './index';

// Real Postgres 16 (embedded locally, TEST_DATABASE_URL in CI). PGlite has a
// single connection and cannot show races; here every call below runs on its
// own pooled connection at the same time.

let h: DbHandle & { url: string };
let cart: CartService;
const guards = new FakeGuardrailService();
const profiles = new StaticProfiles(guards);

beforeAll(async () => {
  h = await createPgTestDb({ seed: true, max: 24 });
  const catalog = createCatalogService({ data: await loadCatalogData(h.db), guardrails: guards, profile: profiles });
  cart = createCartService({ db: h.db, catalog, guardrails: guards, profile: profiles, clock: new FakeClock(), ids: new SequentialIds() });
});
afterAll(async () => {
  await h?.close();
});

let n = 0;
async function user(): Promise<string> {
  const id = `usr_pg_${++n}`;
  await h.db.insert(users).values({ id, isEval: true });
  profiles.set(id, { diet: 'nonveg', city: 'Bengaluru' });
  return id;
}
const code = (r: Result<unknown>) => (r.ok ? 'OK' : r.error.code);
const add = (u: string, dish: string, quantity = 1) => cart.add(u, { dish_id: dish, quantity, replace_cart: false });

describe('cart under concurrent requests (real Postgres)', () => {
  it('20 simultaneous first adds share one cart row and lose no quantity', async () => {
    const u = await user();
    const results = await Promise.all(Array.from({ length: 20 }, () => add(u, 'D0001')));
    expect(results.map(code)).toEqual(Array(20).fill('OK'));
    const c = unwrap(await cart.get(u)).cart;
    expect(c.items).toEqual([expect.objectContaining({ dish_id: 'D0001', quantity: 20 })]);
    expect(c.version).toBe(20);
    expect(await h.db.select().from(carts).where(eq(carts.userId, u))).toHaveLength(1);
    // Every success saw a distinct version: the changes ran one after another.
    const versions = results.map((r) => (r.ok ? r.value.cart.version : -1)).sort((a, b) => a - b);
    expect(versions).toEqual(Array.from({ length: 20 }, (_, i) => i + 1));
  });

  it('the 50 cap holds under a burst of 60 adds', async () => {
    const u = await user();
    const results = await Promise.all(Array.from({ length: 60 }, () => add(u, 'D0002')));
    const codes = results.map(code);
    expect(codes.filter((c) => c === 'OK')).toHaveLength(50);
    expect(codes.filter((c) => c === 'INVALID_QUANTITY')).toHaveLength(10);
    expect(unwrap(await cart.get(u)).cart.items[0]!.quantity).toBe(50);
  });

  it('racing adds from two restaurants never mix restaurants in one cart', async () => {
    const u = await user();
    const calls = Array.from({ length: 16 }, (_, i) => (i % 2 ? add(u, 'D0001') : add(u, 'D0026')));
    const results = await Promise.all(calls);
    const c = unwrap(await cart.get(u)).cart;
    expect(c.items).toHaveLength(1);
    const winner = c.items[0]!.dish_id;
    const okDishes = results.filter((r) => r.ok).map((r) => (r.ok ? r.value.cart.items[0]!.dish_id : ''));
    expect(new Set(okDishes)).toEqual(new Set([winner]));
    expect(c.items[0]!.quantity).toBe(okDishes.length);
    expect(results.filter((r) => !r.ok).every((r) => code(r) === 'CART_RESTAURANT_CONFLICT')).toBe(true);
    expect(results.filter((r) => !r.ok)).toHaveLength(16 - okDishes.length);
  });

  it('mixed adds, sets and removes end in a consistent cart with one version per change', async () => {
    const u = await user();
    unwrap(await add(u, 'D0001', 5));
    unwrap(await add(u, 'D0002', 5));
    const ops = [
      ...Array.from({ length: 10 }, () => add(u, 'D0001')),
      ...Array.from({ length: 5 }, (_, i) => cart.update(u, { dish_id: 'D0003', quantity: i + 1 })),
      cart.update(u, { dish_id: 'D0002', quantity: 0 }),
    ];
    const results = await Promise.all(ops);
    expect(results.map(code).every((c) => c === 'OK')).toBe(true);
    const c = unwrap(await cart.get(u)).cart;
    expect(c.items.find((i) => i.dish_id === 'D0001')!.quantity).toBe(15);
    expect(c.items.find((i) => i.dish_id === 'D0002')).toBeUndefined();
    expect(c.items.find((i) => i.dish_id === 'D0003')!.quantity).toBeGreaterThanOrEqual(1);
    // 2 setup adds + 16 changes (each update_cart sets a different quantity), one version each.
    expect(c.version).toBe(18);
    const versions = results.map((r) => (r.ok ? r.value.cart.version : -1)).sort((a, b) => a - b);
    expect(versions).toEqual(Array.from({ length: 16 }, (_, i) => i + 3));
  });

  it('a change waits for the row lock held by another transaction', async () => {
    const u = await user();
    unwrap(await add(u, 'D0001'));
    const blocker = new pg.Client({ connectionString: h.url });
    await blocker.connect();
    try {
      await blocker.query('BEGIN');
      await blocker.query('SELECT id FROM carts WHERE user_id = $1 FOR UPDATE', [u]);
      let settled = false;
      const pending = add(u, 'D0001').then((r) => {
        settled = true;
        return r;
      });
      await new Promise((r) => setTimeout(r, 400));
      expect(settled).toBe(false);
      // While the lock is held, an outside update lands; the waiting add must build on it.
      await blocker.query(`UPDATE cart_items SET quantity = 7 WHERE dish_id = 'D0001' AND cart_id = (SELECT id FROM carts WHERE user_id = $1)`, [u]);
      await blocker.query('COMMIT');
      const r = unwrap(await pending);
      expect(r.cart.items[0]!.quantity).toBe(8);
    } finally {
      await blocker.end();
    }
  });
});
