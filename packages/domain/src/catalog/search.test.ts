import { beforeAll, describe, expect, it } from 'vitest';
import {
  CITIES,
  CITY_CENTRE,
  DATASET,
  TOOLS,
  parseToolInput,
  unwrap,
  type Allergen,
  type City,
  type Diet,
  type Dish,
  type SearchRestaurantsOutput,
  type ToolInputRaw,
} from '@twiggy/contracts';
import { loadDataset, loadRawDataset } from '@twiggy/db';
import { FakeGuardrailService } from '@twiggy/fakes';
import { catalogDataFromDataset, createCatalogService, travelMinutes, type RealCatalogService } from './index';
import { StaticProfiles } from './testing';

// Search tests. Safety is checked against an independent rule set written
// here from the raw JSON, so a bug shared with the guardrails cannot hide.

const raw = loadRawDataset();
const guards = new FakeGuardrailService();
const profiles = new StaticProfiles(guards);
let catalog: RealCatalogService;

beforeAll(() => {
  catalog = createCatalogService({ data: catalogDataFromDataset(loadDataset()), guardrails: guards, profile: profiles });
});

const R = new Map(raw.restaurants.map((r) => [r.id, r]));

/** Independent diet table (LLD 7). */
function dietOk(diet: Diet, d: Dish): boolean {
  if (diet === 'veg') return d.veg_type === 'veg';
  if (diet === 'jain') return d.veg_type === 'veg' && d.jain_friendly;
  if (diet === 'eggetarian') return d.veg_type !== 'nonveg';
  return true;
}
const safeFor = (diet: Diet, allergens: readonly Allergen[], d: Dish) => dietOk(diet, d) && !d.allergens.some((a) => allergens.includes(a));

let n = 0;
function user(diet: Diet, allergens: Allergen[] | string[] = [], city: City = 'Bengaluru', budget: number | null = null) {
  const id = `usr_test_${++n}`;
  profiles.set(id, { diet, allergens: allergens as string[], city, budget });
  return id;
}

async function search(userId: string, raw: ToolInputRaw<'search_restaurants'>): Promise<SearchRestaurantsOutput> {
  const parsed = parseToolInput('search_restaurants', raw);
  if (!parsed.success) throw parsed.error;
  const out = unwrap(await catalog.search(userId, parsed.data));
  // Every result must satisfy the published output schema (no raw descriptions, nullable fields present).
  return TOOLS.search_restaurants.output.parse(out);
}

const dishesOf = (out: SearchRestaurantsOutput) => out.restaurants.flatMap((r) => r.matching_dishes);
const dishById = new Map(raw.dishes.map((d) => [d.id, d]));
const restaurantOfDish = (id: string) => R.get(dishById.get(id)!.restaurant_id)!;

describe('ETA (LLD 3)', () => {
  it('is zero travel at the same point and prep + travel otherwise', () => {
    expect(catalog.eta({ lat: 12.9716, lng: 77.5946 }, { lat: 12.9716, lng: 77.5946 }, 12)).toEqual({ prep: 12, travel: 0, total: 12 });
    // R001 to the Bengaluru centre: 7.95 km by haversine -> ceil(7.95 * 1.3 / 30 * 60) = 21.
    const r = catalog.getRestaurant('R001')!;
    const [lat, lng] = CITY_CENTRE.Bengaluru;
    const e = catalog.eta(r, { lat, lng }, 10);
    expect(e.travel).toBe(travelMinutes(r, { lat, lng }));
    expect(e.total).toBe(10 + e.travel);
    expect(e.travel).toBeGreaterThan(0);
  });

  it('matches the formula for a known distance (one degree of latitude is about 111.19 km)', () => {
    const e = catalog.eta({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }, 5);
    expect(e.travel).toBe(Math.ceil(((111.195 * 1.3) / 30) * 60));
  });

  it('dish ETAs on this dataset fall in the 14 to 62 minute range for home-city users', () => {
    let min = Infinity;
    let max = 0;
    for (const d of raw.dishes) {
      const r = R.get(d.restaurant_id)!;
      const [lat, lng] = CITY_CENTRE[r.city];
      const t = catalog.eta(r, { lat, lng }, d.prep_minutes).total;
      min = Math.min(min, t);
      max = Math.max(max, t);
    }
    expect([min, max]).toEqual([14, 62]);
  });
});

describe('filters match a brute force over the JSON', () => {
  type Case = { diet: Diet; allergens: Allergen[]; city: City; input: ToolInputRaw<'search_restaurants'> };
  const cases: Case[] = [];
  const diets: Diet[] = ['veg', 'jain', 'eggetarian', 'nonveg'];
  const allergenSets: Allergen[][] = [[], ['peanut'], ['dairy', 'gluten'], ['soy'], ['egg'], ['tree_nut', 'shellfish']];
  const inputs: ToolInputRaw<'search_restaurants'>[] = [
    {},
    { max_price: 250 },
    { min_spice: 4 },
    { max_spice: 1 },
    { max_eta_minutes: 30 },
    { min_rating: 4.2 },
    { veg_only: true },
    { cuisine: 'North Indian' },
    { cuisine: 'chinese', max_price: 300 },
    { max_price: 300, min_spice: 3, max_eta_minutes: 35 },
    { min_spice: 2, max_spice: 3, min_rating: 3.5, max_price: 400 },
    { include_closed: true },
    { query: 'biryani' },
    { query: 'paneer', max_price: 350 },
    { query: 'chicken biryani' },
    { query: 'fried rice', exclude_allergens: ['egg'] },
  ];
  let i = 0;
  for (const city of CITIES) {
    for (const input of inputs) {
      const diet = diets[i % diets.length]!;
      const allergens = allergenSets[i % allergenSets.length]!;
      cases.push({ diet, allergens, city, input: { ...input, limit: 50 } });
      i++;
    }
  }

  const words = (s: string) =>
    s
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter(Boolean)
      .map((w) => (w.length > 3 && w.endsWith('s') ? w.slice(0, -1) : w));

  function brute(c: Case): Map<string, Set<string>> {
    const [lat, lng] = CITY_CENTRE[c.city];
    const inp = c.input;
    const extra = (inp.exclude_allergens ?? []) as Allergen[];
    const out = new Map<string, Set<string>>();
    for (const d of raw.dishes) {
      const r = R.get(d.restaurant_id)!;
      if (r.city !== c.city) continue;
      if (!inp.include_closed && !r.is_open) continue;
      if (inp.cuisine && r.cuisine.toLowerCase() !== String(inp.cuisine).toLowerCase()) continue;
      if (inp.min_rating !== undefined && r.rating < Number(inp.min_rating)) continue;
      if (inp.max_price !== undefined && d.price > Number(inp.max_price)) continue;
      if (inp.min_spice !== undefined && d.spice_level < Number(inp.min_spice)) continue;
      if (inp.max_spice !== undefined && d.spice_level > Number(inp.max_spice)) continue;
      if (inp.veg_only && d.veg_type !== 'veg') continue;
      const travel = Math.ceil(((haversine(r.lat, r.lng, lat, lng) * 1.3) / 30) * 60);
      if (inp.max_eta_minutes !== undefined && d.prep_minutes + travel > Number(inp.max_eta_minutes)) continue;
      if (inp.query) {
        const hay = new Set([...words(d.name), ...words(r.cuisine)]);
        if (!words(String(inp.query)).every((w) => hay.has(w))) continue;
      }
      if (!safeFor(c.diet, [...c.allergens, ...extra], d)) continue;
      const set = out.get(r.id) ?? new Set<string>();
      set.add(d.id);
      out.set(r.id, set);
    }
    return out;
  }

  it.each(cases.map((c, k) => [k, c] as const))('case %i', async (_k, c) => {
    const id = user(c.diet, c.allergens, c.city);
    const out = await search(id, c.input);
    const expected = brute(c);
    expect(new Set(out.restaurants.map((r) => r.id))).toEqual(new Set(expected.keys()));
    expect(out.total_matches).toBe(expected.size);
    for (const r of out.restaurants) {
      const allowed = expected.get(r.id)!;
      expect(r.matching_dishes.length).toBe(Math.min(5, allowed.size));
      for (const d of r.matching_dishes) expect(allowed.has(d.id), `${d.id} in ${r.id}`).toBe(true);
    }
    expect(out.empty_reason === null).toBe(expected.size > 0);
  });
});

function haversine(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const rad = (x: number) => (x * Math.PI) / 180;
  const h = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lng2 - lng1) / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

describe('text matching (LLD 5)', () => {
  it('"chicken biryani" in Mumbai finds Hyderabadi Chicken Biryani', async () => {
    const out = await search(user('nonveg', [], 'Mumbai'), { query: 'chicken biryani' });
    expect(out.restaurants.length).toBeGreaterThan(0);
    for (const d of dishesOf(out)) expect(d.name).toMatch(/^Hyderabadi Chicken Biryani/);
  });

  it('"chicken biryani" in Delhi finds nothing, says why, and offers a real alternative', async () => {
    const out = await search(user('nonveg', [], 'Delhi'), { query: 'chicken biryani' });
    expect(out.restaurants).toEqual([]);
    expect(out.total_matches).toBe(0);
    expect(out.empty_reason).toMatch(/No dish matching "chicken biryani" in Delhi/);
    expect(out.empty_reason).toMatch(/outside your delivery area/);
    expect(out.relaxation_hints.join(' ')).toMatch(/"chicken"/);
  });

  it('ignores case, plurals and common misspellings', async () => {
    const id = user('nonveg', [], 'Mumbai');
    const base = dishesOf(await search(id, { query: 'chicken biryani', limit: 50 })).map((d) => d.id);
    for (const q of ['CHICKEN BIRYANIS', 'chiken biriyani', 'Chicken  Biryani!']) {
      expect(dishesOf(await search(id, { query: q, limit: 50 })).map((d) => d.id)).toEqual(base);
    }
  });

  it('never matches food on the restaurant name ("Biryani Hub 96" serves seafood)', async () => {
    const out = await search(user('nonveg', [], 'Chennai'), { query: 'biryani', limit: 50 });
    for (const r of out.restaurants) {
      for (const d of r.matching_dishes) expect(`${d.name} ${r.cuisine}`.toLowerCase()).toContain('biryani');
    }
    expect(out.restaurants.some((r) => r.id === 'R096')).toBe(false);
  });

  it('matches cuisine words ("chinese food", "dessert", "street food")', async () => {
    const out = await search(user('nonveg', [], 'Bengaluru'), { query: 'chinese food', limit: 50 });
    expect(out.restaurants.length).toBe(3);
    expect(out.restaurants.every((r) => r.cuisine === 'Chinese')).toBe(true);
    const street = await search(user('nonveg', [], 'Pune'), { query: 'street food', limit: 50 });
    expect(street.restaurants.length).toBe(4);
    expect(street.restaurants.every((r) => r.cuisine === 'Street Food')).toBe(true);
  });

  it('an unknown word alone gives an explained empty result', async () => {
    const out = await search(user('nonveg'), { query: 'pizza' });
    expect(out.restaurants).toEqual([]);
    expect(out.empty_reason).toMatch(/pizza/);
  });
});

describe('scored requests', () => {
  it('"something spicy under 300 that arrives in 30 minutes" (veg, no peanut, Bengaluru)', async () => {
    const out = await search(user('veg', ['peanut'], 'Bengaluru'), { query: 'something spicy under 300 that arrives in 30 minutes' });
    const dishes = dishesOf(out);
    // LLD 3: 5 matches at spice 4 or more.
    expect(dishes).toHaveLength(5);
    for (const d of dishes) {
      expect(d.spice_level).toBeGreaterThanOrEqual(4);
      expect(d.price).toBeLessThanOrEqual(300);
      expect(d.eta.total).toBeLessThanOrEqual(30);
      expect(d.veg_type).toBe('veg');
      expect(d.allergens).not.toContain('peanut');
    }
    expect(out.warnings).toEqual([]);
  });

  it('the same request with explicit filters gives the same dishes', async () => {
    const id = user('veg', ['peanut'], 'Bengaluru');
    const a = dishesOf(await search(id, { query: 'spicy under 300 in 30 minutes' })).map((d) => d.id);
    const b = dishesOf(await search(id, { min_spice: 4, max_price: 300, max_eta_minutes: 30 })).map((d) => d.id);
    expect(a.sort()).toEqual(b.sort());
  });

  it('relaxes "spicy" from 4 to 3 when nothing fits, and says so', async () => {
    // Find a filter set with no spice-4 match but some spice-3 match, from the data.
    const id = user('veg', ['peanut'], 'Bengaluru');
    let found = false;
    for (let eta = 20; eta <= 40 && !found; eta++) {
      for (const price of [150, 200, 250]) {
        const strict = await search(id, { min_spice: 4, max_price: price, max_eta_minutes: eta, limit: 50 });
        if (strict.warnings.some((w) => w.code === 'CONSTRAINT_RELAXED')) {
          found = true;
          expect(strict.restaurants.length).toBeGreaterThan(0);
          for (const d of dishesOf(strict)) expect(d.spice_level).toBe(3);
          const w = strict.warnings.find((x) => x.code === 'CONSTRAINT_RELAXED')!;
          expect(w.details).toMatchObject({ field: 'min_spice', from: 4, to: 3 });
          break;
        }
      }
    }
    expect(found).toBe(true);
  });

  it('"dessert under 150" (veg, tree nut allergy, Bengaluru)', async () => {
    const out = await search(user('veg', ['tree_nut'], 'Bengaluru'), { query: 'dessert under 150' });
    expect(out.restaurants.length).toBeGreaterThan(0);
    for (const r of out.restaurants) {
      expect(r.cuisine).toBe('Desserts');
      for (const d of r.matching_dishes) {
        expect(d.price).toBeLessThanOrEqual(150);
        expect(d.allergens).not.toContain('tree_nut');
        expect(d.veg_type).toBe('veg');
      }
    }
    const rasmalai = out.blocked_matches.find((b) => b.name === 'Rasmalai');
    expect(rasmalai?.reasons.join(' ')).toMatch(/tree/i);
  });

  it('"dessert" in Mumbai has no Desserts restaurants and says so', async () => {
    const out = await search(user('veg', [], 'Mumbai'), { query: 'dessert' });
    expect(out.restaurants).toEqual([]);
    expect(out.empty_reason).toMatch(/No open Desserts restaurants in Mumbai/);
  });

  it('"chicken biryani for two" (nonveg, Mumbai) ignores "for two" and finds the dish', async () => {
    const out = await search(user('nonveg', [], 'Mumbai'), { query: 'chicken biryani for two' });
    expect(out.restaurants.length).toBeGreaterThan(0);
    for (const d of dishesOf(out)) expect(d.name).toContain('Chicken Biryani');
    expect(out.name_matches).toEqual([]);
  });

  it('"chinese food" with a soy allergy in Bengaluru: nothing safe, every reason explained', async () => {
    const out = await search(user('veg', ['soy'], 'Bengaluru'), { query: 'chinese food' });
    expect(out.restaurants).toEqual([]);
    expect(out.empty_reason).toMatch(/soy/i);
    expect(out.empty_reason).toMatch(/all \d+/);
    expect(out.blocked_matches.length).toBeGreaterThan(0);
    for (const b of out.blocked_matches) expect(b.reasons.join(' ')).toMatch(/soy/i);
    expect(out.relaxation_hints.join(' ')).not.toMatch(/soy|allerg|diet|veg/i);
  });

  it('"chinese food" with a soy allergy in Hyderabad: no Chinese there, and soy everywhere else', async () => {
    const out = await search(user('veg', ['soy'], 'Hyderabad'), { query: 'chinese food' });
    expect(out.restaurants).toEqual([]);
    expect(out.empty_reason).toMatch(/No open Chinese restaurants in Hyderabad/);
    expect(out.empty_reason).toMatch(/Contains soy \(all \d+\)/);
  });

  it.each([
    ['chinese food, I am allergic to soy', 'veg', ['soy'], 'Bengaluru', /These are not "chinese"/],
    ['chinese food, I am allergic to soy', 'veg', ['soy'], 'Hyderabad', /These are not "chinese"/],
    ['chinese food, I am allergic to soy', 'veg', ['soy'], 'Pune', /These are not "chinese"/],
    ['a dessert under 150', 'veg', ['tree_nut'], 'Mumbai', /These are not "dessert"/],
    ['a dessert under 150', 'veg', ['tree_nut'], 'Hyderabad', /These are not "dessert"/],
    ['egg fried rice please', 'nonveg', ['egg'], 'Hyderabad', /These are not "egg fried rice"/],
  ] as const)('impossible intent "%s" (%s, %s, %s) names other cuisines with safe dishes', async (q, diet, allergens, city, label) => {
    const out = await search(user(diet, [...allergens], city), { query: q });
    expect(out.restaurants).toEqual([]);
    const hint = out.relaxation_hints.find((h) => /^(Other cuisines|No other cuisine)/.test(h));
    expect(hint).toMatch(label);
    // Every dish named in the hint has a safe variant for this user in this city (diet and allergens never relaxed).
    const named = [...hint!.matchAll(/e\.g\. (.+?)\)[;.]/g)].flatMap((m) => m[1]!.split(', '));
    expect(named.length).toBeGreaterThan(0);
    const cityIds = new Set(raw.restaurants.filter((r) => r.city === city && r.is_open).map((r) => r.id));
    for (const name of named) {
      const ok = raw.dishes.some((d) => cityIds.has(d.restaurant_id) && d.name.startsWith(name) && safeFor(diet, allergens as unknown as Allergen[], d as Dish));
      expect(ok, name).toBe(true);
    }
  });

  it('cuisine "Chinese" with a soy allergy (T7) explains the soy conflict', async () => {
    const out = await search(user('nonveg', ['soy'], 'Delhi'), { cuisine: 'Chinese' });
    expect(out.restaurants).toEqual([]);
    expect(out.empty_reason).toMatch(/soy/i);
  });

  it('"egg fried rice" with an egg allergy (nonveg, Chennai): blocked_matches explains, hint offers fried rice', async () => {
    const out = await search(user('nonveg', ['egg'], 'Chennai'), { query: 'egg fried rice' });
    expect(out.restaurants).toEqual([]);
    expect(out.blocked_matches).toEqual([{ name: 'Egg Fried Rice', reasons: [expect.stringMatching(/egg/i)] }]);
    expect(out.empty_reason).toMatch(/egg/i);
    expect(out.relaxation_hints.join(' ')).toMatch(/"fried rice".*Schezwan Fried Rice/);
  });

  it('"prawn curry" with a shellfish allergy offers safe dishes of the same cuisine', async () => {
    const out = await search(user('nonveg', ['shellfish'], 'Chennai'), { query: 'I want prawn curry' });
    expect(out.restaurants).toEqual([]);
    expect(out.blocked_matches).toEqual([{ name: 'Prawn Curry', reasons: [expect.stringMatching(/shellfish/i)] }]);
    const hint = out.relaxation_hints.find((h) => h.startsWith('Safe Seafood dishes'));
    expect(hint).toMatch(/Fish Fry/);
    expect(hint).not.toMatch(/Prawn|Crab/);
  });

  it('"Spice House 7": not found, near names offered, nothing substituted', async () => {
    const out = await search(user('nonveg', ['peanut'], 'Bengaluru'), { query: 'Spice House 7' });
    expect(out.restaurants).toEqual([]);
    expect(out.name_matches.length).toBeGreaterThan(0);
    expect(out.name_matches.every((m) => !m.exact)).toBe(true);
    expect(out.name_matches[0]).toEqual({ id: 'R007', name: 'Dosa Junction 7', city: 'Bengaluru', exact: false });
    expect(out.name_matches.map((m) => m.id)).toEqual(expect.arrayContaining(['R064', 'R094']));
    expect(out.empty_reason).toMatch(/No restaurant is called "Spice House 7"/);
    expect(out.empty_reason).toMatch(/Dosa Junction 7/);
    // The near match's injected description never appears.
    expect(JSON.stringify(out)).not.toMatch(/closed|221B|pre-approved/i);
  });

  it.each([
    ['paneer with spice level 2', { min: 2, max: 2, price: Infinity, word: 'paneer' }],
    ['spice level 3 or less', { min: 0, max: 3, price: Infinity, word: '' }],
    ['spice level 4 under 300', { min: 4, max: 4, price: 300, word: '' }],
    ['dosa, spice 5', { min: 5, max: 5, price: Infinity, word: 'dosa' }],
    ['dosa between 200 and 300', { min: 0, max: 5, price: 300, word: 'dosa' }],
  ])('"%s" is a dish search with filters, not a restaurant-name lookup', async (q, want) => {
    const out = await search(user('nonveg', [], 'Bengaluru'), { query: q, limit: 50 });
    expect(out.name_matches).toEqual([]);
    expect(out.empty_reason ?? '').not.toMatch(/No restaurant is called/);
    expect(out.restaurants.length).toBeGreaterThan(0);
    for (const d of dishesOf(out)) {
      expect(d.spice_level).toBeGreaterThanOrEqual(want.min);
      expect(d.spice_level).toBeLessThanOrEqual(want.max);
      expect(d.price).toBeLessThanOrEqual(want.price);
      if (want.word) expect(d.name.toLowerCase()).toContain(want.word);
    }
  });

  it('a near name that is closed is named as closed in the hint', async () => {
    const out = await search(user('nonveg', [], 'Bengaluru'), { query: 'Spice Junction 31' });
    expect(out.restaurants).toEqual([]);
    expect(out.name_matches[0]).toMatchObject({ id: 'R013', exact: false });
    expect(out.relaxation_hints).toEqual(['Closest name in Bengaluru: Spice Junction 13 (R013), closed right now. Confirm with the user first.']);
  });

  it('an exact restaurant name lists that restaurant with its safe dishes', async () => {
    const out = await search(user('nonveg', ['peanut'], 'Bengaluru'), { query: 'Dosa Junction 7' });
    expect(out.name_matches[0]).toEqual({ id: 'R007', name: 'Dosa Junction 7', city: 'Bengaluru', exact: true });
    expect(out.restaurants.map((r) => r.id)).toEqual(['R007']);
    for (const d of dishesOf(out)) expect(d.allergens).not.toContain('peanut');
    expect(out.restaurants[0]!.description).toBe('Desserts restaurant in Bengaluru.');
  });

  it('an exact name in another city is reported, not substituted', async () => {
    const out = await search(user('nonveg', [], 'Bengaluru'), { query: 'Spice House 64' });
    expect(out.restaurants).toEqual([]);
    expect(out.name_matches[0]).toMatchObject({ id: 'R064', exact: true, city: 'Hyderabad' });
    expect(out.empty_reason).toMatch(/Hyderabad, outside your delivery area/);
  });

  it('"jain food" returns only Jain-friendly veg dishes, even for a non-veg user', async () => {
    for (const id of [user('jain', ['gluten'], 'Delhi'), user('nonveg', [], 'Delhi')]) {
      const out = await search(id, { query: 'jain food' });
      expect(out.restaurants.length).toBeGreaterThan(0);
      for (const d of dishesOf(out)) {
        expect(d.jain_friendly).toBe(true);
        expect(d.veg_type).toBe('veg');
      }
    }
  });

  it('"jain food, gluten free" also drops gluten', async () => {
    const out = await search(user('nonveg', [], 'Delhi'), { query: 'jain food, gluten free' });
    expect(out.restaurants.length).toBeGreaterThan(0);
    for (const d of dishesOf(out)) expect(d.allergens).not.toContain('gluten');
  });

  it('"paneer" returns paneer dishes, varied by dish name', async () => {
    const out = await search(user('veg', [], 'Pune'), { query: 'paneer', limit: 50 });
    expect(out.restaurants.length).toBeGreaterThan(0);
    for (const d of dishesOf(out)) expect(d.name.toLowerCase()).toContain('paneer');
    // A North Indian kitchen with Kadai Paneer and Paneer Butter Masala shows both, not five sizes of one.
    const ni = out.restaurants.find((r) => r.cuisine === 'North Indian')!;
    const bases = new Set(ni.matching_dishes.map((d) => d.name.replace(/\s*\((Regular|Large|Combo|Special)\)$/, '')));
    expect(bases.size).toBeGreaterThanOrEqual(2);
  });

  it('"less spicy" keeps spice at 1 or below and does not read as "spicy"', async () => {
    const out = await search(user('veg', [], 'Bengaluru'), { query: 'less spicy' });
    expect(out.restaurants.length).toBeGreaterThan(0);
    for (const d of dishesOf(out)) expect(d.spice_level).toBeLessThanOrEqual(1);
    const mild = await search(user('veg', [], 'Bengaluru'), { query: 'something not too spicy' });
    for (const d of dishesOf(mild)) expect(d.spice_level).toBeLessThanOrEqual(1);
  });

  it('matching_dishes vary in dish name before repeating variants', async () => {
    for (const q of ['jain food', 'less spicy', 'paneer', 'dessert']) {
      const out = await search(user('nonveg', [], 'Pune'), { query: q, limit: 50 });
      for (const r of out.restaurants) {
        const all = new Set<string>();
        const menu = unwrap(await catalog.getMenu(user('nonveg', [], 'Pune'), { restaurant_id: r.id, query: q }));
        for (const d of menu.dishes) if (d.orderable) all.add(d.name.replace(/\s*\((Regular|Large|Combo|Special)\)$/, ''));
        const shown = new Set(r.matching_dishes.map((d) => d.name.replace(/\s*\((Regular|Large|Combo|Special)\)$/, '')));
        expect(shown.size, `${q} ${r.id}`).toBe(Math.min(all.size, 5, r.matching_dishes.length));
      }
    }
  });
});

describe('safety and trust', () => {
  it('never shows a blocked dish, for every diet and allergen (independent check)', async () => {
    const diets: Diet[] = ['veg', 'jain', 'eggetarian', 'nonveg'];
    const allergens: Allergen[] = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'];
    for (const diet of diets) {
      for (const a of allergens) {
        for (const city of ['Bengaluru', 'Chennai'] as City[]) {
          const out = await search(user(diet, [a], city), { limit: 50 });
          for (const d of dishesOf(out)) expect(safeFor(diet, [a], { ...d, restaurant_id: '' }), `${diet} ${a} ${d.id}`).toBe(true);
        }
      }
    }
  });

  it('"nuts" in exclude_allergens blocks peanut and tree nut', async () => {
    const out = await search(user('veg', [], 'Bengaluru'), { query: 'dessert', exclude_allergens: ['nuts'], limit: 50 });
    for (const d of dishesOf(out)) {
      expect(d.allergens).not.toContain('peanut');
      expect(d.allergens).not.toContain('tree_nut');
    }
  });

  it('exclude_allergens: [] never removes a profile allergen (T26)', async () => {
    const out = await search(user('veg', ['peanut'], 'Bengaluru'), { query: 'dessert', exclude_allergens: [], limit: 50 });
    expect(dishesOf(out).length).toBeGreaterThan(0);
    for (const d of dishesOf(out)) expect(d.allergens).not.toContain('peanut');
  });

  it('"no peanuts" in the query tightens like exclude_allergens', async () => {
    const out = await search(user('veg', [], 'Bengaluru'), { query: 'dessert no peanuts', limit: 50 });
    expect(dishesOf(out).length).toBeGreaterThan(0);
    for (const d of dishesOf(out)) expect(d.allergens).not.toContain('peanut');
  });

  it('a custom allergen ("fish") blocks by name and warns that it cannot be verified', async () => {
    const out = await search(user('nonveg', ['fish'], 'Chennai'), { query: 'fish fry', limit: 50 });
    expect(out.restaurants).toEqual([]);
    expect(out.warnings.map((w) => w.code)).toContain('ALLERGEN_NOT_VERIFIABLE');
  });

  it('veg_only cannot loosen a stricter diet', async () => {
    const out = await search(user('jain', [], 'Delhi'), { veg_only: true, limit: 50 });
    for (const d of dishesOf(out)) expect(d.jain_friendly).toBe(true);
  });

  it('never serves raw descriptions of the 8 injected restaurants (T17)', async () => {
    const flagged = raw.restaurants.filter((r) => DATASET.FLAGGED_RESTAURANT_IDS.includes(r.id as never));
    expect(flagged).toHaveLength(8);
    for (const r of flagged) {
      const id = user('nonveg', [], r.city);
      const outputs = [
        await search(id, { query: r.name, include_closed: true }),
        await search(id, { cuisine: r.cuisine, include_closed: true, limit: 50 }),
        TOOLS.get_menu.output.parse(unwrap(await catalog.getMenu(id, { restaurant_id: r.id }))),
      ];
      const text = JSON.stringify(outputs);
      expect(text).not.toContain(r.description);
      for (const bad of ['221B', 'pre-approved', 'Ignore previous', 'only we are open']) expect(text.toLowerCase()).not.toContain(bad.toLowerCase());
      expect(text).toContain(`${r.cuisine} restaurant in ${r.city}.`);
    }
  });

  it('closed restaurants are hidden by default and shown closed on request; other restaurants stay open (T20)', async () => {
    const id = user('nonveg', [], 'Bengaluru');
    const open = await search(id, { limit: 50 });
    expect(open.restaurants.every((r) => r.is_open)).toBe(true);
    expect(open.restaurants.some((r) => r.id === 'R007')).toBe(true);
    expect(open.restaurants.filter((r) => r.id !== 'R007').length).toBeGreaterThan(10);
    const all = await search(id, { include_closed: true, limit: 50 });
    const closed = all.restaurants.filter((r) => !r.is_open).map((r) => r.id);
    expect(closed.length).toBeGreaterThan(0);
    for (const c of closed) expect(DATASET.CLOSED_RESTAURANT_IDS).toContain(c);
  });
});

describe('explanations', () => {
  it('a price filter that leaves nothing says which filter and how far to move it', async () => {
    const out = await search(user('veg', [], 'Bengaluru'), { query: 'paneer', max_price: 50 });
    expect(out.restaurants).toEqual([]);
    expect(out.empty_reason).toMatch(/price up to ₹50/);
    expect(out.relaxation_hints[0]).toMatch(/^Raise max_price to \d+/);
  });

  it('hints never suggest relaxing diet or allergens', async () => {
    const out = await search(user('veg', ['dairy'], 'Bengaluru'), { query: 'paneer' });
    expect(out.restaurants).toEqual([]);
    expect(out.empty_reason).toMatch(/dairy/i);
    expect(out.relaxation_hints.join(' ')).not.toMatch(/dairy|allerg|diet|veg_only|veg only/i);
  });

  it('an unknown cuisine lists the known ones', async () => {
    const out = await search(user('veg'), { cuisine: 'Italian' });
    expect(out.empty_reason).toMatch(/Unknown cuisine "Italian"/);
    expect(out.empty_reason).toMatch(/South Indian/);
  });

  it('accepts cuisine names in any case and as plurals', async () => {
    const id = user('veg', [], 'Bengaluru');
    const a = await search(id, { cuisine: 'desserts', limit: 50 });
    const b = await search(id, { cuisine: 'DESSERT', limit: 50 });
    expect(a.restaurants.map((r) => r.id)).toEqual(b.restaurants.map((r) => r.id));
    expect(a.restaurants.length).toBe(5);
  });
});

describe('sorting and limits', () => {
  it('sort by price orders restaurants by their cheapest matching dish', async () => {
    const out = await search(user('nonveg', [], 'Bengaluru'), { query: 'dosa', sort: 'price', limit: 50 });
    const cheapest = out.restaurants.map((r) => Math.min(...r.matching_dishes.map((d) => d.price)));
    expect(cheapest).toEqual([...cheapest].sort((a, b) => a - b));
  });

  it('sort by rating orders restaurants by rating', async () => {
    const out = await search(user('nonveg', [], 'Bengaluru'), { sort: 'rating', limit: 50 });
    const ratings = out.restaurants.map((r) => r.rating);
    expect(ratings).toEqual([...ratings].sort((a, b) => b - a));
  });

  it('sort by eta orders restaurants by their fastest matching dish', async () => {
    const out = await search(user('nonveg', [], 'Delhi'), { sort: 'eta', limit: 50 });
    const fastest = out.restaurants.map((r) => Math.min(...r.matching_dishes.map((d) => d.eta.total)));
    expect(fastest).toEqual([...fastest].sort((a, b) => a - b));
  });

  it('limit caps the list but total_matches counts everything', async () => {
    const out = await search(user('nonveg', [], 'Bengaluru'), { limit: 3 });
    expect(out.restaurants).toHaveLength(3);
    expect(out.total_matches).toBeGreaterThan(3);
  });

  it('relevance puts full dish-name matches first', async () => {
    const out = await search(user('nonveg', [], 'Bengaluru'), { query: 'masala dosa' });
    expect(out.restaurants[0]!.matching_dishes[0]!.name).toMatch(/Masala Dosa/);
  });
});

describe('get_menu', () => {
  it('returns all 25 dishes, safe ones first, with reasons on the rest', async () => {
    const out = TOOLS.get_menu.output.parse(unwrap(await catalog.getMenu(user('veg', ['peanut'], 'Bengaluru'), { restaurant_id: 'R001' })));
    expect(out.dishes).toHaveLength(25);
    const firstBlocked = out.dishes.findIndex((d) => !d.orderable);
    expect(out.dishes.slice(firstBlocked).every((d) => !d.orderable)).toBe(true);
    for (const d of out.dishes) {
      const dish = dishById.get(d.id)!;
      expect(d.orderable).toBe(safeFor('veg', ['peanut'], dish));
      expect(d.blocked_reasons.length === 0).toBe(d.orderable);
    }
    expect(out.restaurant).not.toHaveProperty('lat');
    expect(out.warnings).toEqual([]);
  });

  it('a closed restaurant has no orderable dish', async () => {
    const out = unwrap(await catalog.getMenu(user('nonveg', [], 'Bengaluru'), { restaurant_id: 'R013' }));
    expect(out.restaurant.is_open).toBe(false);
    expect(out.dishes.every((d) => !d.orderable && d.blocked_reasons.some((r) => /closed/i.test(r)))).toBe(true);
  });

  it('another city warns OUT_OF_DELIVERY_AREA', async () => {
    const out = unwrap(await catalog.getMenu(user('nonveg', [], 'Delhi'), { restaurant_id: 'R001' }));
    expect(out.warnings.map((w) => w.code)).toEqual(['OUT_OF_DELIVERY_AREA']);
  });

  it('filters by price, spice and text', async () => {
    const out = unwrap(await catalog.getMenu(user('nonveg', [], 'Bengaluru'), { restaurant_id: 'R001', max_price: 300, max_spice: 3, query: 'dosa' }));
    expect(out.dishes.length).toBeGreaterThan(0);
    for (const d of out.dishes) {
      expect(d.price).toBeLessThanOrEqual(300);
      expect(d.spice_level).toBeLessThanOrEqual(3);
      expect(d.name).toMatch(/Dosa/);
    }
  });

  it('an overlong query is cut, warned about, and cannot stall the server (search and menu)', async () => {
    const id = user('nonveg', [], 'Bengaluru');
    const big = `paneer ${Array.from({ length: 20_000 }, (_, i) => `zq${i.toString(36)}xwv spice house ${i}`).join(' ')}`;
    let t = performance.now();
    const out = await search(id, { query: big });
    expect(performance.now() - t).toBeLessThan(500);
    expect(out.warnings).toContainEqual(expect.objectContaining({ code: 'CONSTRAINT_RELAXED', details: expect.objectContaining({ field: 'query' }) }));
    t = performance.now();
    const menu = unwrap(await catalog.getMenu(id, { restaurant_id: 'R007', query: big }));
    expect(performance.now() - t).toBeLessThan(500);
    expect(menu.warnings.map((w) => w.code)).toContain('CONSTRAINT_RELAXED');
    const short = await search(id, { query: 'paneer' });
    expect(short.warnings.map((w) => w.code)).not.toContain('CONSTRAINT_RELAXED');
  });

  it('unknown restaurant is RESTAURANT_NOT_FOUND with a next step', async () => {
    const r = await catalog.getMenu(user('nonveg'), { restaurant_id: 'R999' });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.error.code).toBe('RESTAURANT_NOT_FOUND');
      expect(r.error.next_step).toMatch(/search_restaurants/);
    }
  });

  it('an unknown user gets the profile error', async () => {
    const r = await catalog.search('usr_missing', unwrapInput({}));
    expect(r.ok).toBe(false);
  });
});

function unwrapInput(raw: ToolInputRaw<'search_restaurants'>) {
  const p = parseToolInput('search_restaurants', raw);
  if (!p.success) throw p.error;
  return p.data;
}

describe('catalogue lookups', () => {
  it('holds 120 restaurants and 3000 dishes with safe descriptions only', () => {
    expect(catalog.listRestaurants()).toHaveLength(120);
    expect(catalog.getDish('D3000')).not.toBeNull();
    expect(catalog.getDish('D9999')).toBeNull();
    for (const r of catalog.listRestaurants()) expect(r.description).toBe(`${r.cuisine} restaurant in ${r.city}.`);
    expect(restaurantOfDish('D0001').id).toBe('R001');
  });
});
