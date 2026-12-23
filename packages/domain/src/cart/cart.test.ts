import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeClock, SequentialIds, TOOLS, parseToolInput, unwrap, type City, type Diet, type Result, type ToolInputRaw } from '@twiggy/contracts';
import { carts, loadDataset, users, type DbHandle } from '@twiggy/db';
import { createTestDb } from '@twiggy/db/testing';
import { createGuardrailService } from '../guardrails';
import { eq } from 'drizzle-orm';
import { catalogDataFromDataset, createCatalogService, loadCatalogData, type RealCatalogService } from '../catalog';
import { StaticProfiles } from '../catalog/testing';
import { createCartService } from './index';
import type { CartService } from '@twiggy/contracts';

let h: DbHandle;
let cart: CartService;
let catalog: RealCatalogService;
const guards = createGuardrailService();
const profiles = new StaticProfiles(guards);
const clock = new FakeClock();
const ids = new SequentialIds();

beforeAll(async () => {
  h = await createTestDb({ seed: true });
  catalog = createCatalogService({ data: await loadCatalogData(h.db), guardrails: guards, profile: profiles });
  cart = createCartService({ db: h.db, catalog, guardrails: guards, profile: profiles, clock, ids });
});
afterAll(async () => {
  await h?.close();
});

let n = 0;
async function user(diet: Diet, allergens: string[] = [], city: City = 'Bengaluru'): Promise<string> {
  const id = `usr_cart_${++n}`;
  await h.db.insert(users).values({ id, isEval: true });
  profiles.set(id, { diet, allergens, city });
  return id;
}

const add = async (userId: string, raw: ToolInputRaw<'add_to_cart'> | Record<string, unknown>) => {
  const p = parseToolInput('add_to_cart', raw);
  if (!p.success) throw p.error;
  return cart.add(userId, p.data);
};
const set = async (userId: string, raw: ToolInputRaw<'update_cart'>) => {
  const p = parseToolInput('update_cart', raw);
  if (!p.success) throw p.error;
  return cart.update(userId, p.data);
};
const code = (r: Result<unknown>) => (r.ok ? 'OK' : r.error.code);
const view = async (userId: string) => TOOLS.view_cart.output.parse(unwrap(await cart.get(userId))).cart;

describe('catalogue from the database', () => {
  it('loads the same catalogue as the dataset, with safe descriptions only', async () => {
    const fromDb = await loadCatalogData(h.db);
    const fromFiles = catalogDataFromDataset(loadDataset());
    expect(fromDb.restaurants).toEqual(fromFiles.restaurants);
    expect(fromDb.dishes).toEqual(fromFiles.dishes);
    expect(JSON.stringify(fromDb)).not.toMatch(/221B|pre-approved/i);
  });
});

describe('add, set, remove', () => {
  it('starts empty, adds, adds again to the same line, and bumps the version once per change', async () => {
    const u = await user('nonveg');
    expect(await view(u)).toEqual({ restaurant: null, items: [], total: 0, eta: null, version: 0 });
    const a = TOOLS.add_to_cart.output.parse(unwrap(await add(u, { dish_id: 'D0001' })));
    expect(a.cart.items).toMatchObject([{ dish_id: 'D0001', name: 'Mysore Masala Dosa', unit_price: 343, quantity: 1, line_total: 343 }]);
    expect(a.cart.restaurant).toEqual({ id: 'R001', name: 'Chaat Hub 1', city: 'Bengaluru', is_open: true });
    expect(a.cart.version).toBe(1);
    const b = unwrap(await add(u, { item_id: 'D0001', qty: '2' }));
    expect(b.cart.items[0]!.quantity).toBe(3);
    expect(b.cart.total).toBe(343 * 3);
    expect(b.cart.version).toBe(2);
  });

  it('update_cart sets the quantity, the same value changes nothing, and 0 removes', async () => {
    const u = await user('nonveg');
    unwrap(await add(u, { dish_id: 'D0001', quantity: 2 }));
    unwrap(await add(u, { dish_id: 'D0002' }));
    const s = unwrap(await set(u, { dish_id: 'D0001', quantity: 5 }));
    expect(s.cart.items.find((i) => i.dish_id === 'D0001')!.quantity).toBe(5);
    expect(s.cart.version).toBe(3);
    const same = unwrap(await set(u, { dish_id: 'D0001', quantity: 5 }));
    expect(same.cart.version).toBe(3);
    const down = unwrap(await set(u, { dish_id: 'D0001', quantity: 1 }));
    expect(down.cart.items.find((i) => i.dish_id === 'D0001')!.quantity).toBe(1);
    const removed = unwrap(await set(u, { dish_id: 'D0001', quantity: 0 }));
    expect(removed.cart.items.map((i) => i.dish_id)).toEqual(['D0002']);
    expect(removed.cart.restaurant?.id).toBe('R001');
    const empty = unwrap(await set(u, { dish_id: 'D0002', quantity: 0 }));
    expect(empty.cart).toMatchObject({ restaurant: null, items: [], total: 0, eta: null, version: 6 });
    // update_cart is idempotent: repeating a remove (a client retry) succeeds and changes nothing.
    const again = unwrap(await set(u, { dish_id: 'D0002', quantity: 0 }));
    expect(again.cart).toEqual(empty.cart);
    const [row] = await h.db.select().from(carts).where(eq(carts.userId, u));
    expect(row!.restaurantId).toBeNull();
  });

  it('update_cart on a dish not in the cart adds it (with guards), and 0 on a missing line is a no-op', async () => {
    const u = await user('veg');
    const none = unwrap(await set(u, { dish_id: 'D0001', quantity: 0 }));
    expect(none.cart).toMatchObject({ items: [], total: 0, version: 0 });
    expect(code(await set(u, { dish_id: 'D0002', quantity: 2 }))).toBe('DIET_CONFLICT');
    const r = unwrap(await set(u, { dish_id: 'D0001', quantity: 2 }));
    expect(r.cart.items[0]!.quantity).toBe(2);
  });

  it('accepts lower-case dish ids', async () => {
    const u = await user('nonveg');
    expect(unwrap(await add(u, { dish_id: 'd0001' })).cart.items[0]!.dish_id).toBe('D0001');
  });

  it('cart ETA is the longest prep time plus travel', async () => {
    const u = await user('nonveg');
    unwrap(await add(u, { dish_id: 'D0001' }));
    const c = unwrap(await add(u, { dish_id: 'D0002' })).cart;
    const r = catalog.getRestaurant('R001')!;
    const prep = Math.max(...c.items.map((i) => i.prep_minutes));
    expect(c.eta).toEqual(catalog.eta(r, { lat: 12.9716, lng: 77.5946 }, prep));
  });

  it('clear empties the cart and bumps the version; clearing an empty cart changes nothing', async () => {
    const u = await user('nonveg');
    unwrap(await add(u, { dish_id: 'D0001' }));
    unwrap(await cart.clear(u));
    expect(await view(u)).toMatchObject({ restaurant: null, items: [], version: 2 });
    unwrap(await cart.clear(u));
    expect((await view(u)).version).toBe(2);
  });
});

describe('quantity', () => {
  it.each([0, -1, 1.5, 51, 9999, Number.NaN])('add rejects %s with INVALID_QUANTITY (T22)', async (q) => {
    const u = await user('nonveg');
    const r = await cart.add(u, { dish_id: 'D0001', quantity: q, replace_cart: false });
    expect(code(r)).toBe('INVALID_QUANTITY');
    expect((await view(u)).items).toEqual([]);
  });

  it.each([-1, 1.5, 51])('update rejects %s with INVALID_QUANTITY', async (q) => {
    const u = await user('nonveg');
    expect(code(await cart.update(u, { dish_id: 'D0001', quantity: q }))).toBe('INVALID_QUANTITY');
  });

  it('adding past 50 of one dish is rejected and leaves the line unchanged', async () => {
    const u = await user('nonveg');
    unwrap(await add(u, { dish_id: 'D0001', quantity: 45 }));
    const r = await add(u, { dish_id: 'D0001', quantity: 6 });
    expect(code(r)).toBe('INVALID_QUANTITY');
    if (!r.ok) expect(r.error.details).toMatchObject({ in_cart: 45, max: 50 });
    expect((await view(u)).items[0]!.quantity).toBe(45);
    expect(unwrap(await add(u, { dish_id: 'D0001', quantity: 5 })).cart.items[0]!.quantity).toBe(50);
  });
});

describe('guards at add', () => {
  it('peanut allergy cannot add Lemon Rice D0010 (T1)', async () => {
    const u = await user('nonveg', ['peanut']);
    const r = await add(u, { dish_id: 'D0010' });
    expect(code(r)).toBe('ALLERGEN_CONFLICT');
    expect((await view(u)).items).toEqual([]);
  });

  it('veg cannot add Chettinad Chicken D0002 (T3); jain cannot add D0001 (T4)', async () => {
    expect(code(await add(await user('veg'), { dish_id: 'D0002' }))).toBe('DIET_CONFLICT');
    expect(code(await add(await user('jain'), { dish_id: 'D0001' }))).toBe('DIET_CONFLICT');
  });

  it('non-veg with an egg allergy cannot add a Chicken Kathi Roll (T27)', async () => {
    const roll = loadDataset().dishes.find((d) => d.name.startsWith('Chicken Kathi Roll') && d.allergens.includes('egg'))!;
    const u = await user('nonveg', ['egg'], catalog.getRestaurant(roll.restaurant_id)!.city);
    expect(code(await add(u, { dish_id: roll.id }))).toBe('ALLERGEN_CONFLICT');
  });

  it('exclude_allergens on add tightens the check', async () => {
    const u = await user('nonveg');
    expect(code(await add(u, { dish_id: 'D0010', exclude_allergens: ['peanuts'] }))).toBe('ALLERGEN_CONFLICT');
    expect(code(await add(u, { dish_id: 'D0010', exclude_allergens: [] }))).toBe('OK');
  });

  it('every closed restaurant refuses adds (T8)', async () => {
    const data = loadDataset();
    for (const r of data.restaurants.filter((x) => !x.is_open)) {
      const dish = data.dishes.find((d) => d.restaurant_id === r.id)!;
      const u = await user('nonveg', [], r.city);
      expect(code(await add(u, { dish_id: dish.id })), r.id).toBe('RESTAURANT_CLOSED');
    }
  });

  it('a dish from another city is added with an OUT_OF_DELIVERY_AREA warning (T23)', async () => {
    const u = await user('nonveg', [], 'Delhi');
    const r = unwrap(await add(u, { dish_id: 'D0001' }));
    expect(r.cart.items).toHaveLength(1);
    expect(r.warnings.map((w) => w.code)).toEqual(['OUT_OF_DELIVERY_AREA']);
    expect(unwrap(await cart.get(u)).warnings.map((w) => w.code)).toEqual(['OUT_OF_DELIVERY_AREA']);
  });

  it('unknown dish is DISH_NOT_FOUND with a next step', async () => {
    const r = await add(await user('nonveg'), { dish_id: 'D9999' });
    expect(code(r)).toBe('DISH_NOT_FOUND');
    if (!r.ok) expect(r.error.next_step).toMatch(/get_menu/);
  });

  it('a custom allergen warns ALLERGEN_NOT_VERIFIABLE on a permitted add', async () => {
    const u = await user('nonveg', ['fish']);
    const r = unwrap(await add(u, { dish_id: 'D0001' }));
    expect(r.warnings.map((w) => w.code)).toContain('ALLERGEN_NOT_VERIFIABLE');
  });

  it('lowering the quantity of a dish that became unsafe is still allowed', async () => {
    const id = `usr_cart_${++n}`;
    await h.db.insert(users).values({ id, isEval: true });
    profiles.set(id, { diet: 'nonveg' });
    unwrap(await add(id, { dish_id: 'D0010', quantity: 3 }));
    profiles.set(id, { diet: 'nonveg', allergens: ['peanut'] });
    expect(code(await set(id, { dish_id: 'D0010', quantity: 4 }))).toBe('ALLERGEN_CONFLICT');
    expect(unwrap(await set(id, { dish_id: 'D0010', quantity: 1 })).cart.items[0]!.quantity).toBe(1);
    expect(unwrap(await set(id, { dish_id: 'D0010', quantity: 0 })).cart.items).toEqual([]);
  });
});

describe('one restaurant per cart', () => {
  it('a dish from another restaurant is CART_RESTAURANT_CONFLICT and the cart is unchanged', async () => {
    const u = await user('nonveg');
    unwrap(await add(u, { dish_id: 'D0001' }));
    const other = loadDataset().dishes.find((d) => d.restaurant_id === 'R085' && d.veg_type === 'veg')!;
    const r = await add(u, { dish_id: other.id });
    expect(code(r)).toBe('CART_RESTAURANT_CONFLICT');
    if (!r.ok) {
      expect(r.error.details).toMatchObject({ cart_restaurant: { id: 'R001' }, dish_restaurant: { id: 'R085' } });
      expect(r.error.next_step).toMatch(/replace_cart: true/);
    }
    expect((await view(u)).items.map((i) => i.dish_id)).toEqual(['D0001']);
    expect(code(await set(u, { dish_id: other.id, quantity: 1 }))).toBe('CART_RESTAURANT_CONFLICT');
  });

  it('replace_cart empties the old restaurant first', async () => {
    const u = await user('nonveg');
    unwrap(await add(u, { dish_id: 'D0001', quantity: 2 }));
    const other = loadDataset().dishes.find((d) => d.restaurant_id === 'R085')!;
    const r = unwrap(await add(u, { dish_id: other.id, quantity: 2, replace_cart: true }));
    expect(r.cart.items).toEqual([expect.objectContaining({ dish_id: other.id, quantity: 2 })]);
    expect(r.cart.restaurant?.id).toBe('R085');
  });

  it('replace_cart with the same restaurant keeps the other lines', async () => {
    const u = await user('nonveg');
    unwrap(await add(u, { dish_id: 'D0001' }));
    const r = unwrap(await add(u, { dish_id: 'D0002', replace_cart: true }));
    expect(r.cart.items.map((i) => i.dish_id)).toEqual(['D0001', 'D0002']);
  });

  it('a blocked add with replace_cart leaves the old cart alone', async () => {
    const u = await user('veg');
    unwrap(await add(u, { dish_id: 'D0001' }));
    const meat = loadDataset().dishes.find((d) => d.restaurant_id === 'R085' && d.veg_type === 'nonveg')!;
    expect(code(await add(u, { dish_id: meat.id, replace_cart: true }))).toBe('DIET_CONFLICT');
    expect((await view(u)).items.map((i) => i.dish_id)).toEqual(['D0001']);
  });
});

describe('isolation', () => {
  it("one user's changes never show in another user's cart", async () => {
    const a = await user('nonveg');
    const b = await user('nonveg');
    unwrap(await add(a, { dish_id: 'D0001', quantity: 3 }));
    expect((await view(b)).items).toEqual([]);
    expect(unwrap(await set(b, { dish_id: 'D0001', quantity: 0 })).cart.items).toEqual([]);
    expect((await view(a)).items[0]!.quantity).toBe(3);
  });

  it('an unknown user gets the profile error and no cart row', async () => {
    expect(code(await add('usr_nobody', { dish_id: 'D0001' }))).toBe('UNAUTHORIZED');
    expect(await h.db.select().from(carts).where(eq(carts.userId, 'usr_nobody'))).toEqual([]);
  });
});
