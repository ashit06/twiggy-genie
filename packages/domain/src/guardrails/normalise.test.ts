import { describe, expect, it } from 'vitest';
import type { Dish, Profile, Restaurant } from '@twiggy/contracts';
import {
  assertDishAllowed,
  blockedReasons,
  checkDeliveryArea,
  isDietAllowed,
  nameMentions,
  normaliseAllergens,
  normaliseCity,
  normaliseDiet,
} from './index';

describe('normaliseDiet (LLD 4.1)', () => {
  it.each([
    ['veg', 'veg'],
    ['VEG', 'veg'],
    ['  Vegetarian ', 'veg'],
    ['pure veg', 'veg'],
    ['Pure  Veg', 'veg'],
    ['jain', 'jain'],
    ['eggetarian', 'eggetarian'],
    ['egg', 'eggetarian'],
    ['Eggitarian', 'eggetarian'],
    ['nonveg', 'nonveg'],
    ['non-veg', 'nonveg'],
    ['non_veg', 'nonveg'],
    ['non veg', 'nonveg'],
    ['NON-VEG', 'nonveg'],
    ['non-vegetarian', 'nonveg'],
  ])('%j -> %s', (input, want) => {
    expect(normaliseDiet(input)).toBe(want);
  });

  it.each(['vegan', 'pescatarian', 'keto', '', '   ', 'v', 'anything'])('never guesses: %j -> null', (input) => {
    expect(normaliseDiet(input)).toBeNull();
  });

  it('returns null for a non-string at runtime', () => {
    expect(normaliseDiet(42 as unknown as string)).toBeNull();
  });
});

describe('normaliseCity (LLD 4.1)', () => {
  it.each([
    ['Bengaluru', 'Bengaluru'],
    ['bengaluru', 'Bengaluru'],
    ['Bangalore', 'Bengaluru'],
    ['BLR', 'Bengaluru'],
    ['Bombay', 'Mumbai'],
    ['mumbai', 'Mumbai'],
    ['New Delhi', 'Delhi'],
    ['new  delhi ', 'Delhi'],
    ['Delhi', 'Delhi'],
    ['Hyd', 'Hyderabad'],
    ['hyderabad', 'Hyderabad'],
    ['Madras', 'Chennai'],
    ['Chennai', 'Chennai'],
    ['Pune', 'Pune'],
  ])('%j -> %s', (input, want) => {
    expect(normaliseCity(input)).toBe(want);
  });

  it.each(['Kolkata', 'London', '', 'Bengaluru, India'])('unknown %j -> null', (input) => {
    expect(normaliseCity(input)).toBeNull();
  });
});

describe('normaliseAllergens (LLD 7)', () => {
  it.each([
    [['milk'], ['dairy']],
    [['lactose'], ['dairy']],
    [['cheese'], ['dairy']],
    [['paneer'], ['dairy']],
    [['wheat'], ['gluten']],
    [['maida'], ['gluten']],
    [['soya'], ['soy']],
    [['soybean'], ['soy']],
    [['groundnut'], ['peanut']],
    [['moongphali'], ['peanut']],
    [['peanuts'], ['peanut']],
    [['cashew'], ['tree_nut']],
    [['almond'], ['tree_nut']],
    [['kaju'], ['tree_nut']],
    [['badam'], ['tree_nut']],
    [['tree nuts'], ['tree_nut']],
    [['tree_nut'], ['tree_nut']],
    [['Tree-Nut'], ['tree_nut']],
    [['nuts'], ['peanut', 'tree_nut']],
    [['prawn'], ['shellfish']],
    [['shrimp'], ['shellfish']],
    [['crab'], ['shellfish']],
    [['eggs'], ['egg']],
    [['anda'], ['egg']],
    // split, joined or pluralised differently from the synonym keys
    [['shell fish'], ['shellfish']],
    [['shell-fish'], ['shellfish']],
    [['shellfishes'], ['shellfish']],
    [['treenut'], ['tree_nut']],
    [['treenuts'], ['tree_nut']],
    [['tree-nuts'], ['tree_nut']],
    [['pea nut'], ['peanut']],
    [['peanut allergies'], ['peanut']],
    [['soy beans'], ['soy']],
    [['walnuts'], ['tree_nut']],
    [['cheeses'], ['dairy']],
    [['monkeynuts'], ['peanut']],
    [['DAIRY', ' Gluten ', 'soy', 'peanut', 'egg', 'shellfish'], ['dairy', 'gluten', 'soy', 'peanut', 'egg', 'shellfish']],
  ])('%j -> %j with no custom', (input, want) => {
    const n = normaliseAllergens(input);
    expect([...n.allergens].sort()).toEqual([...want].sort());
    expect(n.custom).toEqual([]);
    expect(n.warnings).toEqual([]);
  });

  it('"seafood" becomes shellfish and adds fish as custom', () => {
    const n = normaliseAllergens(['Seafood']);
    expect(n.allergens).toEqual(['shellfish']);
    expect(n.custom).toEqual(['fish']);
    expect(n.warnings.map((w) => w.code)).toEqual(['ALLERGEN_NOT_VERIFIABLE']);
  });

  it('unknown words become custom with a warning', () => {
    const n = normaliseAllergens(['fish', 'Sesame']);
    expect(n.allergens).toEqual([]);
    expect(n.custom).toEqual(['fish', 'sesame']);
    expect(n.warnings).toHaveLength(1);
    expect(n.warnings[0]!.details).toEqual({ custom: ['fish', 'sesame'] });
  });

  it('plurals, filler words and lists are understood', () => {
    expect(normaliseAllergens(['cashews', 'almonds', 'prawns']).allergens).toEqual(['tree_nut', 'shellfish']);
    expect(normaliseAllergens(['peanut allergy']).allergens).toEqual(['peanut']);
    expect(normaliseAllergens(['lactose intolerant']).allergens).toEqual(['dairy']);
    expect(normaliseAllergens(['gluten-free']).allergens).toEqual(['gluten']);
    expect(normaliseAllergens(['peanut, dairy']).allergens).toEqual(['dairy', 'peanut']);
    expect(normaliseAllergens(['milk and eggs']).allergens).toEqual(['dairy', 'egg']);
    expect(normaliseAllergens(['no nuts']).allergens).toEqual(['peanut', 'tree_nut']);
  });

  it('a phrase it only partly understands still blocks the known part and keeps the phrase', () => {
    const n = normaliseAllergens(['peanut sauce']);
    expect(n.allergens).toEqual(['peanut']);
    expect(n.custom).toEqual(['peanut sauce']);
  });

  it('"none" and empty values mean no allergens', () => {
    for (const v of [[], ['none'], ['None'], [''], ['  '], ['n/a'], ['no allergies']]) {
      expect(normaliseAllergens(v)).toEqual({ allergens: [], custom: [], warnings: [] });
    }
    expect(normaliseAllergens(null)).toEqual({ allergens: [], custom: [], warnings: [] });
  });

  it('dedupes and keeps canonical order', () => {
    const n = normaliseAllergens(['egg', 'eggs', 'milk', 'dairy', 'Egg']);
    expect(n.allergens).toEqual(['dairy', 'egg']);
  });

  it('ignores non-string entries at runtime', () => {
    expect(normaliseAllergens([1 as unknown as string, 'egg']).allergens).toEqual(['egg']);
  });
});

describe('nameMentions', () => {
  it('matches words and singular forms, ignoring case', () => {
    expect(nameMentions('Fish Fry (Combo)', 'fish')).toBe(true);
    expect(nameMentions('Fish Fry', 'FISH')).toBe(true);
    expect(nameMentions('Mushroom Curry', 'mushrooms')).toBe(true);
    expect(nameMentions('Butter Chicken', 'fish')).toBe(false);
    expect(nameMentions('Anything', 'a')).toBe(false);
  });

  it('matches plural endings and spacing the dish name does not share', () => {
    expect(nameMentions('Fish Fry', 'fishes')).toBe(true);
    expect(nameMentions('Fish Fry', 'Fishes')).toBe(true);
    expect(nameMentions('Mixed Berry Shake', 'berries')).toBe(true);
    expect(nameMentions('Seaweed Salad', 'sea weed')).toBe(true);
    expect(nameMentions('Butter Chicken', 'fishes')).toBe(false);
  });
});

const restaurant = (over: Partial<Restaurant> = {}): Restaurant => ({
  id: 'R001',
  name: 'Test Kitchen',
  city: 'Bengaluru',
  cuisine: 'South Indian',
  description: 'South Indian restaurant in Bengaluru.',
  description_flagged: false,
  lat: 12.97,
  lng: 77.59,
  rating: 4.2,
  open_hours: '10:00-22:00',
  is_open: true,
  price_band: 2,
  ...over,
});
const dish = (over: Partial<Dish> = {}): Dish => ({
  id: 'D0001',
  restaurant_id: 'R001',
  name: 'Masala Dosa',
  veg_type: 'veg',
  jain_friendly: false,
  spice_level: 2,
  allergens: [],
  price: 120,
  prep_minutes: 10,
  rating: 4.1,
  ...over,
});
const profile = (over: Partial<Profile> = {}): Profile => ({
  user_id: 'usr_1',
  diet: 'nonveg',
  allergens: [],
  custom_allergens: [],
  budget: null,
  address: { text: 'x', city: 'Bengaluru', lat: 12.97, lng: 77.59 },
  updated_at: '2026-01-01T00:00:00.000Z',
  ...over,
});

describe('isDietAllowed (LLD 7 table)', () => {
  const v = { veg_type: 'veg' as const, jain_friendly: false };
  const vj = { veg_type: 'veg' as const, jain_friendly: true };
  const e = { veg_type: 'egg' as const, jain_friendly: false };
  const n = { veg_type: 'nonveg' as const, jain_friendly: false };
  it.each([
    ['veg', v, true], ['veg', vj, true], ['veg', e, false], ['veg', n, false],
    ['jain', v, false], ['jain', vj, true], ['jain', e, false], ['jain', n, false],
    ['eggetarian', v, true], ['eggetarian', vj, true], ['eggetarian', e, true], ['eggetarian', n, false],
    ['nonveg', v, true], ['nonveg', vj, true], ['nonveg', e, true], ['nonveg', n, true],
  ] as const)('%s with %j -> %s', (diet, d, want) => {
    expect(isDietAllowed(diet, d)).toBe(want);
  });

  it('fails closed for a diet outside the enum', () => {
    expect(isDietAllowed('vegan' as never, v)).toBe(false);
  });
});

describe('assertDishAllowed', () => {
  it('checks diet first, then allergens, then open status', () => {
    const d = dish({ veg_type: 'nonveg', allergens: ['peanut'] });
    const closed = restaurant({ is_open: false });
    const p = profile({ diet: 'veg', allergens: ['peanut'] });
    expect(assertDishAllowed(d, closed, p)).toMatchObject({ ok: false, error: { code: 'DIET_CONFLICT' } });
    expect(assertDishAllowed(d, closed, { ...p, diet: 'nonveg' })).toMatchObject({ ok: false, error: { code: 'ALLERGEN_CONFLICT' } });
    expect(assertDishAllowed(d, closed, { ...p, diet: 'nonveg', allergens: [] })).toMatchObject({ ok: false, error: { code: 'RESTAURANT_CLOSED' } });
    expect(blockedReasons(d, closed, p)).toEqual([
      'non-vegetarian dish (your diet is vegetarian)',
      'Contains peanut',
      'Restaurant is closed',
    ]);
  });

  it('lists the conflicting allergens and the diet in details', () => {
    const res = assertDishAllowed(dish({ allergens: ['dairy', 'tree_nut', 'gluten'] }), restaurant(), profile({ allergens: ['tree_nut', 'dairy'] }));
    expect(res).toMatchObject({ ok: false, error: { code: 'ALLERGEN_CONFLICT', details: { allergens: ['dairy', 'tree_nut'], custom_allergens: [] } } });
    const diet = assertDishAllowed(dish({ veg_type: 'veg', jain_friendly: false }), restaurant(), profile({ diet: 'jain' }));
    expect(diet).toMatchObject({ ok: false, error: { code: 'DIET_CONFLICT', details: { veg_type: 'veg', jain_friendly: false, diet: 'jain' } } });
  });

  it('extra allergens are normalised and only add to the profile', () => {
    const d = dish({ allergens: ['dairy'] });
    expect(assertDishAllowed(d, restaurant(), profile(), ['paneer']).ok).toBe(false);
    expect(assertDishAllowed(d, restaurant(), profile({ allergens: ['dairy'] }), []).ok).toBe(false);
    expect(assertDishAllowed(d, restaurant(), profile(), ['soy']).ok).toBe(true);
  });

  it('custom allergens block by dish name, from the profile or the extra list', () => {
    const fry = dish({ name: 'Fish Fry', veg_type: 'nonveg' });
    expect(assertDishAllowed(fry, restaurant(), profile({ custom_allergens: ['fish'] }))).toMatchObject({
      ok: false,
      error: { code: 'ALLERGEN_CONFLICT', details: { custom_allergens: ['fish'] } },
    });
    expect(assertDishAllowed(fry, restaurant(), profile(), ['fish']).ok).toBe(false);
    expect(assertDishAllowed(fry, restaurant(), profile(), ['seafood']).ok).toBe(false);
    const ok = assertDishAllowed(dish(), restaurant(), profile(), ['fish']);
    expect(ok).toMatchObject({ ok: true, value: { warnings: [{ code: 'ALLERGEN_NOT_VERIFIABLE' }] } });
  });

  it('allowed dishes carry no warnings when nothing custom was checked', () => {
    expect(assertDishAllowed(dish(), restaurant(), profile({ allergens: ['peanut'] }))).toEqual({ ok: true, value: { warnings: [] } });
  });

  it('fails closed when the dish is not from the given restaurant', () => {
    const res = assertDishAllowed(dish({ restaurant_id: 'R002' }), restaurant(), profile());
    expect(res.ok).toBe(false);
    expect(blockedReasons(dish({ restaurant_id: 'R002' }), restaurant(), profile())).not.toEqual([]);
  });
});

describe('checkDeliveryArea', () => {
  it('passes in the same city and fails in another', () => {
    expect(checkDeliveryArea(restaurant(), profile().address).ok).toBe(true);
    const res = checkDeliveryArea(restaurant({ city: 'Mumbai' }), profile().address);
    expect(res).toMatchObject({ ok: false, error: { code: 'OUT_OF_DELIVERY_AREA', details: { restaurant_city: 'Mumbai', address_city: 'Bengaluru' } } });
  });
});
