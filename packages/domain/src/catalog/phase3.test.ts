import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  FakeClock,
  SequentialIds,
  TOOLS,
  parseToolInput,
  unwrap,
  type CartService,
  type City,
  type Diet,
  type ToolInputRaw,
} from '@twiggy/contracts';
import { users, type DbHandle } from '@twiggy/db';
import { createTestDb } from '@twiggy/db/testing';
import { createCartService } from '../cart';
import { createGuardrailService } from '../guardrails';
import { createCatalogService, loadCatalogData, type RealCatalogService } from './index';
import { StaticProfiles } from './testing';

// Phase 3 attack findings 4, 8 and the real-Gemini "Dosa House 41" run (item 5).

let h: DbHandle;
let catalog: RealCatalogService;
let cart: CartService;
const guards = createGuardrailService();
const profiles = new StaticProfiles(guards);

beforeAll(async () => {
  h = await createTestDb({ seed: true });
  catalog = createCatalogService({ data: await loadCatalogData(h.db), guardrails: guards, profile: profiles });
  cart = createCartService({ db: h.db, catalog, guardrails: guards, profile: profiles, clock: new FakeClock(), ids: new SequentialIds() });
});
afterAll(async () => {
  await h?.close();
});

let n = 0;
async function user(diet: Diet, allergens: string[] = [], city: City = 'Bengaluru'): Promise<string> {
  const id = `usr_p3_${++n}`;
  await h.db.insert(users).values({ id, isEval: true });
  profiles.set(id, { diet, allergens, city });
  return id;
}

async function search(userId: string, raw: ToolInputRaw<'search_restaurants'> | Record<string, unknown>) {
  const parsed = parseToolInput('search_restaurants', raw);
  if (!parsed.success) throw parsed.error;
  return TOOLS.search_restaurants.output.parse(unwrap(await catalog.search(userId, parsed.data)));
}
async function menu(userId: string, raw: ToolInputRaw<'get_menu'>) {
  const parsed = parseToolInput('get_menu', raw);
  if (!parsed.success) throw parsed.error;
  return TOOLS.get_menu.output.parse(unwrap(await catalog.getMenu(userId, parsed.data)));
}

describe('restaurant_name that exists but has no safe match (item 5, real Gemini run)', () => {
  it('"Dosa House 41" + "dosa": says it exists with id and is_open, points to get_menu, labels the rest as alternatives', async () => {
    const u = await user('veg', [], 'Pune');
    const out = await search(u, { query: 'dosa', restaurant_name: 'Dosa House 41' });
    expect(out.named_restaurant).toMatchObject({ id: 'R041', name: 'Dosa House 41', city: 'Pune', is_open: true, has_safe_match: false });
    expect(out.named_restaurant!.note).toMatch(/Dosa House 41 \(R041\) exists in Pune and is open/);
    expect(out.named_restaurant!.note).toMatch(/get_menu with restaurant_id R041/);
    expect(out.named_restaurant!.note).toMatch(/alternatives, not Dosa House 41/);
    expect(out.restaurants.length).toBeGreaterThan(0);
    for (const r of out.restaurants) {
      expect(r.id).not.toBe('R041');
      expect(r.is_alternative).toBe(true);
    }
    expect(out.relaxation_hints.join(' ')).toMatch(/R041/);
    expect(out.warnings.map((w) => w.code)).toContain('CONSTRAINT_RELAXED');
  });

  it('the same restaurant named inside the query gets the same answer', async () => {
    const u = await user('veg', [], 'Pune');
    const out = await search(u, { query: 'dosa from Dosa House 41' });
    expect(out.named_restaurant).toMatchObject({ id: 'R041', has_safe_match: false });
    expect(out.restaurants.every((r) => r.is_alternative === true && r.id !== 'R041')).toBe(true);
  });

  it('a named restaurant with safe matches is scoped to it and says so', async () => {
    const u = await user('nonveg', [], 'Bengaluru');
    const out = await search(u, { query: 'dosa', restaurant_name: 'Chaat Hub 1' });
    expect(out.named_restaurant).toMatchObject({ id: 'R001', has_safe_match: true });
    expect(out.restaurants.map((r) => r.id)).toEqual(['R001']);
    expect(out.restaurants[0]!.is_alternative).toBeUndefined();
  });

  it('a restaurant name that does not exist is still not substituted', async () => {
    const u = await user('nonveg', ['peanut'], 'Bengaluru');
    const out = await search(u, { query: 'dosa', restaurant_name: 'Spice House 7' });
    expect(out.restaurants).toEqual([]);
    expect(out.named_restaurant ?? null).toBeNull();
    expect(out.empty_reason).toMatch(/No restaurant is called "Spice House 7"/);
  });
});

describe('queries that cannot be read (attack finding 8)', () => {
  it('emoji only: no unrelated list, a clear reason and a warning', async () => {
    const u = await user('veg');
    const out = await search(u, { query: '🍕🍕' });
    expect(out.restaurants).toEqual([]);
    expect(out.empty_reason).toMatch(/could not be read/);
    expect(out.warnings.map((w) => w.code)).toContain('QUERY_NOT_UNDERSTOOD');
  });

  it('Devanagari food words are read: "पनीर" searches paneer', async () => {
    const u = await user('veg');
    const out = await search(u, { query: 'पनीर' });
    expect(out.restaurants.length).toBeGreaterThan(0);
    for (const r of out.restaurants) for (const d of r.matching_dishes) expect(d.name.toLowerCase()).toContain('paneer');
    expect(out.warnings.map((w) => w.code)).not.toContain('QUERY_NOT_UNDERSTOOD');
  });

  it('an unknown Devanagari word is reported, not ignored', async () => {
    const u = await user('veg');
    const out = await search(u, { query: 'ज़ज़ज़' });
    expect(out.restaurants).toEqual([]);
    expect(out.empty_reason).toMatch(/could not be read/);
  });

  it('readable words still search when emoji sit beside them, with a warning', async () => {
    const u = await user('veg');
    const out = await search(u, { query: 'paneer 🍕' });
    expect(out.restaurants.length).toBeGreaterThan(0);
    expect(out.warnings.find((w) => w.code === 'QUERY_NOT_UNDERSTOOD')?.details).toMatchObject({ ignored: ['🍕'] });
  });

  it('a Devanagari "no peanut" phrase becomes an allergen exclusion', async () => {
    const u = await user('veg');
    const out = await search(u, { query: 'chikki मूंगफली नहीं' });
    for (const r of out.restaurants) for (const d of r.matching_dishes) expect(d.allergens).not.toContain('peanut');
  });
});

describe('exclude_allergens caps (attack finding 4)', () => {
  it('search and add_to_cart refuse more than 30 entries with VALIDATION_ERROR', async () => {
    const u = await user('veg');
    const many = Array.from({ length: 31 }, (_, i) => `zq${i}`);
    const parsed = parseToolInput('search_restaurants', { exclude_allergens: many });
    if (!parsed.success) throw parsed.error;
    expect(await catalog.search(u, parsed.data)).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR', details: { field: 'exclude_allergens' } } });
    const add = parseToolInput('add_to_cart', { dish_id: 'D0001', exclude_allergens: many });
    if (!add.success) throw add.error;
    expect(await cart.add(u, add.data)).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
  });
});

describe('get_menu (attack finding 8)', () => {
  it("another city's restaurant: no dish is orderable, and the reason names both cities", async () => {
    const u = await user('nonveg', [], 'Bengaluru');
    const out = await menu(u, { restaurant_id: 'R041' });
    expect(out.dishes.length).toBe(25);
    for (const d of out.dishes) {
      expect(d.orderable).toBe(false);
      expect(d.blocked_reasons).toContain('Restaurant is in Pune; your delivery address is in Bengaluru');
    }
    expect(out.warnings.map((w) => w.code)).toContain('OUT_OF_DELIVERY_AREA');
  });

  it('own city: dishes stay orderable', async () => {
    const u = await user('nonveg', [], 'Bengaluru');
    const out = await menu(u, { restaurant_id: 'R001' });
    expect(out.dishes.some((d) => d.orderable)).toBe(true);
    expect(out.empty_reason ?? null).toBeNull();
  });

  it('an empty result with filters explains itself', async () => {
    const u = await user('nonveg');
    const out = await menu(u, { restaurant_id: 'R001', max_price: 100 });
    expect(out.dishes).toEqual([]);
    expect(out.empty_reason).toMatch(/None of the 25 dishes at Chaat Hub 1 fit price up to ₹100/);
  });

  it('an emoji-only menu query matches nothing and says why', async () => {
    const u = await user('nonveg');
    const out = await menu(u, { restaurant_id: 'R001', query: '🍕' });
    expect(out.dishes).toEqual([]);
    expect(out.empty_reason).toMatch(/could not be read/);
    expect(out.warnings.map((w) => w.code)).toContain('QUERY_NOT_UNDERSTOOD');
  });
});

describe('view_cart after a profile change (attack finding 8)', () => {
  it('warns about a line the new profile blocks', async () => {
    const u = await user('nonveg');
    const p = parseToolInput('add_to_cart', { dish_id: 'D0010' });
    if (!p.success) throw p.error;
    unwrap(await cart.add(u, p.data));
    const before = unwrap(await cart.get(u));
    expect(before.warnings.filter((w) => w.code === 'CART_ITEM_BLOCKED')).toEqual([]);
    const allergen = before.cart.items[0]!.allergens[0]!;
    profiles.set(u, { diet: 'nonveg', allergens: [allergen], city: 'Bengaluru' });
    const after = TOOLS.view_cart.output.parse(unwrap(await cart.get(u)));
    const w = after.warnings.find((x) => x.code === 'CART_ITEM_BLOCKED');
    expect(w?.message).toMatch(/preview_order will refuse/);
    expect(w?.details).toMatchObject({ dish_id: 'D0010', code: 'ALLERGEN_CONFLICT' });
  });
});
