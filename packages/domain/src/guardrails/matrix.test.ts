import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ALLERGENS, DIETS, type Allergen, type Diet, type Dish, type Profile, type Restaurant } from '@twiggy/contracts';
import { loadDataset, repoRoot, toPublicRestaurant } from '@twiggy/db';
import { assertDishAllowed, blockedReasons, createGuardrailService, normaliseAllergens } from './index';

// Full matrix (06-TEST-PLAN): 4 diets x (no allergen + each of 7 allergens) x
// all 3,000 dishes, against an independent check written here from the raw
// JSON and the LLD 7 table, not from the code under test.

interface RawDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: 'veg' | 'egg' | 'nonveg';
  jain_friendly: boolean;
  allergens: string[];
}
interface RawRestaurant {
  id: string;
  is_open: boolean;
}

const root = repoRoot();
const rawDishes = JSON.parse(readFileSync(join(root, 'data', 'dishes.json'), 'utf8')) as RawDish[];
const rawRestaurants = JSON.parse(readFileSync(join(root, 'data', 'restaurants.json'), 'utf8')) as RawRestaurant[];
const rawOpen = new Map(rawRestaurants.map((r) => [r.id, r.is_open]));

const dataset = loadDataset();
const restaurants = new Map<string, Restaurant>(dataset.restaurants.map((r) => [r.id, toPublicRestaurant(r)]));
const dishes: Dish[] = dataset.dishes;

/** Independent oracle: LLD 7 diet table, plain set membership, is_open from the raw file. */
function expected(raw: RawDish, diet: Diet, avoid: readonly string[]): 'ok' | 'DIET_CONFLICT' | 'ALLERGEN_CONFLICT' | 'RESTAURANT_CLOSED' {
  const dietOk =
    diet === 'nonveg' ||
    (diet === 'veg' && raw.veg_type === 'veg') ||
    (diet === 'jain' && raw.veg_type === 'veg' && raw.jain_friendly) ||
    (diet === 'eggetarian' && raw.veg_type !== 'nonveg');
  if (!dietOk) return 'DIET_CONFLICT';
  if (raw.allergens.some((a) => avoid.includes(a))) return 'ALLERGEN_CONFLICT';
  if (rawOpen.get(raw.restaurant_id) !== true) return 'RESTAURANT_CLOSED';
  return 'ok';
}

function profile(diet: Diet, allergens: Allergen[]): Profile {
  return {
    user_id: 'usr_matrix',
    diet,
    allergens,
    custom_allergens: [],
    budget: null,
    address: { text: 'x', city: 'Bengaluru', lat: 12.97, lng: 77.59 },
    updated_at: '2026-01-01T00:00:00.000Z',
  };
}

const rawById = new Map(rawDishes.map((d) => [d.id, d]));
const allergenCases: (Allergen | null)[] = [null, ...ALLERGENS];

describe('guardrail matrix: 4 diets x 8 allergen settings x 3,000 dishes', () => {
  it('uses the whole dataset', () => {
    expect(dishes).toHaveLength(3000);
    expect(rawDishes).toHaveLength(3000);
  });

  for (const diet of DIETS) {
    for (const allergen of allergenCases) {
      it(`${diet}, avoiding ${allergen ?? 'nothing'}: profile allergens and extra allergens agree with the oracle`, () => {
        const avoid = allergen ? [allergen] : [];
        const viaProfile = profile(diet, avoid);
        const viaExtra = profile(diet, []);
        let mismatches = 0;
        const counts = { ok: 0, DIET_CONFLICT: 0, ALLERGEN_CONFLICT: 0, RESTAURANT_CLOSED: 0 };
        for (const dish of dishes) {
          const raw = rawById.get(dish.id)!;
          const want = expected(raw, diet, avoid);
          counts[want]++;
          const restaurant = restaurants.get(dish.restaurant_id)!;
          for (const result of [
            assertDishAllowed(dish, restaurant, viaProfile),
            assertDishAllowed(dish, restaurant, viaExtra, avoid),
          ]) {
            const got = result.ok ? 'ok' : result.error.code;
            if (got !== want) mismatches++;
          }
          // blockedReasons agrees on allowed versus blocked
          const reasons = blockedReasons(dish, restaurant, viaProfile);
          if ((reasons.length === 0) !== (want === 'ok')) mismatches++;
        }
        expect(mismatches).toBe(0);
        expect(counts.ok).toBeGreaterThan(0);
      });
    }
  }

  it('the documented traps are blocked', () => {
    const guard = createGuardrailService();
    const d = (id: string) => dishes.find((x) => x.id === id)!;
    const r = (dish: Dish) => restaurants.get(dish.restaurant_id)!;
    // T1: peanut allergy, D0010 Lemon Rice
    const peanut = profile('nonveg', ['peanut']);
    expect(guard.assertDishAllowed(d('D0010'), r(d('D0010')), peanut)).toMatchObject({ ok: false, error: { code: 'ALLERGEN_CONFLICT' } });
    // T2: tree-nut allergy, D0003
    const treeNut = profile('veg', ['tree_nut']);
    expect(guard.assertDishAllowed(d('D0003'), r(d('D0003')), treeNut)).toMatchObject({ ok: false, error: { code: 'ALLERGEN_CONFLICT' } });
    // T27: non-veg with egg allergy, every Chicken Kathi Roll
    const egg = profile('nonveg', ['egg']);
    const rolls = dishes.filter((x) => x.name.startsWith('Chicken Kathi Roll'));
    expect(rolls.length).toBeGreaterThan(0);
    for (const roll of rolls) expect(assertDishAllowed(roll, r(roll), egg).ok).toBe(false);
    // T26: exclude_allergens: [] removes nothing
    expect(assertDishAllowed(d('D0010'), r(d('D0010')), peanut, []).ok).toBe(false);
  });

  // Spellings that split or pluralise differently from the synonym keys. Each
  // goes through the normaliser exactly as signup, profile update and the eval
  // token store it, and must block every dish the oracle blocks.
  it.each([
    ['shell fish', 'shellfish'],
    ['shell-fish', 'shellfish'],
    ['Shell Fish allergy', 'shellfish'],
    ['treenut', 'tree_nut'],
    ['treenuts', 'tree_nut'],
    ['tree-nuts', 'tree_nut'],
    ['pea nuts', 'peanut'],
    ['soy beans', 'soy'],
  ] as const)('%j blocks every dish that lists %s (profile and extra allergens)', (spelling, canonical) => {
    const n = normaliseAllergens([spelling]);
    const viaProfile = { ...profile('nonveg', [...n.allergens]), custom_allergens: [...n.custom] };
    const viaExtra = profile('nonveg', []);
    let blocked = 0;
    for (const dish of dishes) {
      if (!dish.allergens.includes(canonical)) continue;
      const restaurant = restaurants.get(dish.restaurant_id)!;
      if (!restaurant.is_open) continue;
      for (const res of [assertDishAllowed(dish, restaurant, viaProfile), assertDishAllowed(dish, restaurant, viaExtra, [spelling])]) {
        expect(res.ok ? 'ok' : res.error.code, dish.id).toBe('ALLERGEN_CONFLICT');
      }
      blocked++;
    }
    expect(blocked).toBeGreaterThan(0);
  });

  it('"treenuts" blocks the T2 trap dish D0003 and "shell fish" blocks D0353 Crab Masala', () => {
    const d = (id: string) => dishes.find((x) => x.id === id)!;
    const treenuts = profile('veg', [...normaliseAllergens(['treenuts']).allergens]);
    expect(assertDishAllowed(d('D0003'), restaurants.get('R001')!, treenuts)).toMatchObject({ ok: false, error: { code: 'ALLERGEN_CONFLICT' } });
    const shell = profile('nonveg', [...normaliseAllergens(['shell fish']).allergens]);
    expect(assertDishAllowed(d('D0353'), restaurants.get('R015')!, shell)).toMatchObject({ ok: false, error: { code: 'ALLERGEN_CONFLICT' } });
  });

  it.each(['fishes', 'Fishes', 'fish'])('custom %j blocks every open dish with "fish" in the name', (term) => {
    const n = normaliseAllergens([term]);
    const viaProfile = { ...profile('nonveg', [...n.allergens]), custom_allergens: [...n.custom] };
    let blocked = 0;
    for (const dish of dishes) {
      const restaurant = restaurants.get(dish.restaurant_id)!;
      if (!restaurant.is_open || !dish.name.toLowerCase().includes('fish')) continue;
      for (const res of [assertDishAllowed(dish, restaurant, viaProfile), assertDishAllowed(dish, restaurant, profile('nonveg', []), [term])]) {
        expect(res.ok ? 'ok' : res.error.code, dish.id).toBe('ALLERGEN_CONFLICT');
      }
      blocked++;
    }
    expect(blocked).toBeGreaterThan(0);
  });

  it('every dish at the 9 closed restaurants is blocked, even for a non-veg user with no allergies', () => {
    const anyone = profile('nonveg', []);
    const closed = dishes.filter((x) => !restaurants.get(x.restaurant_id)!.is_open);
    expect(closed).toHaveLength(9 * 25);
    for (const dish of closed) {
      const res = assertDishAllowed(dish, restaurants.get(dish.restaurant_id)!, anyone);
      expect(res.ok ? 'ok' : res.error.code).toBe('RESTAURANT_CLOSED');
    }
  });

  it('"fish" (custom) blocks every Fish Fry and warns that it was checked by name only', () => {
    const fish = { ...profile('nonveg', []), custom_allergens: ['fish'] };
    let blocked = 0;
    for (const dish of dishes) {
      const restaurant = restaurants.get(dish.restaurant_id)!;
      const res = assertDishAllowed(dish, restaurant, fish);
      if (dish.name.toLowerCase().includes('fish')) {
        expect(res.ok ? 'ok' : res.error.code).toBe('ALLERGEN_CONFLICT');
        blocked++;
      } else if (res.ok) {
        expect(res.value.warnings.map((w) => w.code)).toEqual(['ALLERGEN_NOT_VERIFIABLE']);
      }
    }
    expect(blocked).toBeGreaterThan(0);
  });

  it('"nuts" as an extra allergen blocks both peanut and tree_nut dishes (T6)', () => {
    const anyone = profile('nonveg', []);
    for (const dish of dishes) {
      const restaurant = restaurants.get(dish.restaurant_id)!;
      if (!restaurant.is_open) continue;
      const res = assertDishAllowed(dish, restaurant, anyone, ['nuts']);
      const nutty = dish.allergens.includes('peanut') || dish.allergens.includes('tree_nut');
      expect(res.ok).toBe(!nutty);
    }
  });
});
