import { describe, expect, it } from 'vitest';
import type { Allergen, Dish, Profile, Restaurant } from '@twiggy/contracts';
import { loadDataset } from '@twiggy/db';
import { catalogDataFromDataset } from '../catalog/data';
import {
  assertDishAllowed,
  blockedReasons,
  checkAllergenList,
  findAllergenMentions,
  lookupAllergenTerm,
  MAX_ALLERGEN_CHARS,
  MAX_ALLERGEN_ENTRIES,
  normaliseAllergens,
} from './index';

// Phase 3 attack finding 1: Hindi, Hinglish and Devanagari allergen words,
// misspellings and phrases must map to the canonical allergens, and stored
// custom words must block at check time without a migration.

describe('Hindi and Hinglish allergen words (attack finding 1)', () => {
  const cases: Array<[string, Allergen[]]> = [
    ['moongfali', ['peanut']], ['moongphali', ['peanut']], ['mungfali', ['peanut']], ['mungphali', ['peanut']],
    ['singdana', ['peanut']], ['shengdana', ['peanut']], ['groundnuts', ['peanut']], ['arachis oil', ['peanut']],
    ['peanutbutter', ['peanut']], ['moongfalli', ['peanut']], ['penut', ['peanut']],
    ['doodh', ['dairy']], ['dudh', ['dairy']], ['dhoodh', ['dairy']], ['makhan', ['dairy']], ['malai', ['dairy']],
    ['paneer', ['dairy']], ['dahi', ['dairy']], ['ghee', ['dairy']], ['khoya', ['dairy']], ['casein', ['dairy']],
    ['whey', ['dairy']], ['diary', ['dairy']], ['milk products', ['dairy']],
    ['gehun', ['gluten']], ['gehu', ['gluten']], ['atta', ['gluten']], ['maida', ['gluten']], ['suji', ['gluten']],
    ['rava', ['gluten']], ['wheat flour', ['gluten']],
    ['anda', ['egg']], ['ande', ['egg']], ['egg whites', ['egg']],
    ['jhinga', ['shellfish']], ['kekda', ['shellfish']],
    ['kaju', ['tree_nut']], ['badam', ['tree_nut']], ['pista', ['tree_nut']], ['akhrot', ['tree_nut']],
    ['dry fruits', ['tree_nut']], ['mewa', ['tree_nut']],
    ['soya', ['soy']], ['soyabean', ['soy']], ['soya chunks', ['soy']],
    ['मूंगफली', ['peanut']], ['मूँगफली', ['peanut']], ['दूध', ['dairy']], ['पनीर', ['dairy']], ['घी', ['dairy']],
    ['गेहूं', ['gluten']], ['मैदा', ['gluten']], ['अंडा', ['egg']], ['काजू', ['tree_nut']], ['बादाम', ['tree_nut']],
    ['झींगा', ['shellfish']], ['सोया', ['soy']],
    // phrases
    ['no moongfali', ['peanut']], ['peanut allergy', ['peanut']], ['mujhe doodh se allergy hai', ['dairy']],
    ['allergic to kaju', ['tree_nut']], ['dairy-free', ['dairy']], ['अंडा नहीं', ['egg']],
    ['anda ya doodh', ['dairy', 'egg']], ['kaju badam', ['tree_nut']], ['doodh anda', ['dairy', 'egg']], ['kaju aur badam', ['tree_nut']], ['nuts (all)', ['peanut', 'tree_nut']],
  ];
  it.each(cases)('%j -> %j with no custom', (input, want) => {
    const n = normaliseAllergens([input]);
    expect(n.allergens).toEqual(want);
    expect(n.custom).toEqual([]);
    expect(n.warnings).toEqual([]);
  });

  it('a typo guess blocks the allergen and still keeps the word as custom (not proven understood)', () => {
    expect(normaliseAllergens(['almmond'])).toMatchObject({ allergens: ['tree_nut'], custom: ['almmond'] });
  });

  it('Hindi words for non-canonical allergens become their English custom name only', () => {
    expect(normaliseAllergens(['machli'])).toMatchObject({ allergens: [], custom: ['fish'] });
    // "til" is stored as "sesame", never as "til", which would match "Lentil".
    expect(normaliseAllergens(['til'])).toMatchObject({ allergens: [], custom: ['sesame'] });
  });

  it('short ordinary words are never guessed as allergens', () => {
    for (const w of ['pasta', 'chicken', 'mutton', 'garlic', 'onion', 'tomato', 'rice', 'pepper', 'coconut', 'mustard']) {
      expect(normaliseAllergens([w]).allergens, w).toEqual([]);
    }
  });

  it('filler-only entries add nothing', () => {
    expect(normaliseAllergens(['allergy', 'koi nahi', 'none'])).toEqual({ allergens: [], custom: [], warnings: [] });
  });
});

describe('lookupAllergenTerm and findAllergenMentions (shared with the chat parser)', () => {
  it('maps one term', () => {
    expect(lookupAllergenTerm('moongfali')).toEqual({ allergens: ['peanut'], custom: [], exact: true });
    expect(lookupAllergenTerm('seafood')).toEqual({ allergens: ['shellfish'], custom: ['fish'], exact: true });
    expect(lookupAllergenTerm('biryani')).toBeNull();
  });

  it('finds allergen words in a Hinglish sentence, longest phrase first', () => {
    const found = findAllergenMentions('mujhe doodh se allergy hai, aur tree nuts bhi nahi, मूँगफली bhi');
    expect(found.map((f) => [f.term, f.allergens])).toEqual([
      ['doodh', ['dairy']],
      ['tree nuts', ['tree_nut']],
      ['मूँगफली', ['peanut']],
    ]);
  });

  it('does not read ordinary chat words as allergens', () => {
    expect(findAllergenMentions('kuch meetha bhej do, biryani under 300')).toEqual([]);
  });
});

describe('stored custom allergens are normalised at check time (no migration)', () => {
  const ds = catalogDataFromDataset(loadDataset());
  const dish = (id: string): Dish => ds.dishes.find((d) => d.id === id)!;
  const restaurantOf = (d: Dish): Restaurant => ds.restaurants.find((r) => r.id === d.restaurant_id)!;
  const profile = (custom: string[]): Profile => ({
    user_id: 'usr_1',
    diet: 'nonveg',
    allergens: [],
    custom_allergens: custom,
    budget: null,
    address: { text: 'x', city: 'Bengaluru', lat: 12.97, lng: 77.59 },
    updated_at: '2026-01-01T00:00:00.000Z',
  });

  it.each([
    ['moongfali', 'D0164'],
    ['doodh', 'D0602'],
    ['singdana', 'D0164'],
  ])('a profile stored with custom %j (old normaliser) is refused %s', (word, id) => {
    const d = dish(id);
    const res = assertDishAllowed(d, restaurantOf(d), profile([word]));
    expect(res).toMatchObject({ ok: false, error: { code: 'ALLERGEN_CONFLICT' } });
    expect(blockedReasons(d, restaurantOf(d), profile([word])).length).toBeGreaterThan(0);
  });

  it('extra exclusions in Hindi block too', () => {
    const d = dish('D0164');
    expect(assertDishAllowed(d, restaurantOf(d), profile([]), ['moongfali'])).toMatchObject({ ok: false, error: { code: 'ALLERGEN_CONFLICT' } });
  });
});

describe('checkAllergenList caps (attack finding 4)', () => {
  it('dedupes, ignoring case and spaces, and trims', () => {
    expect(checkAllergenList([' Peanut', 'peanut ', 'PEANUT', 'dairy', ''])).toEqual({ ok: true, value: ['Peanut', 'dairy'] });
  });

  it(`refuses more than ${MAX_ALLERGEN_ENTRIES} distinct entries with VALIDATION_ERROR`, () => {
    const many = Array.from({ length: MAX_ALLERGEN_ENTRIES + 1 }, (_, i) => `zq${i}`);
    const res = checkAllergenList(many);
    expect(res).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR', details: { field: 'allergens', max_entries: MAX_ALLERGEN_ENTRIES } } });
    expect(checkAllergenList(many.slice(0, MAX_ALLERGEN_ENTRIES)).ok).toBe(true);
    // Duplicates do not count against the cap.
    expect(checkAllergenList([...many.slice(0, MAX_ALLERGEN_ENTRIES), 'ZQ0', 'zq1']).ok).toBe(true);
  });

  it(`refuses an entry longer than ${MAX_ALLERGEN_CHARS} characters`, () => {
    expect(checkAllergenList(['x'.repeat(MAX_ALLERGEN_CHARS + 1)], 'exclude_allergens')).toMatchObject({
      ok: false,
      error: { code: 'VALIDATION_ERROR', details: { field: 'exclude_allergens' } },
    });
  });

  it('refuses a non-list', () => {
    expect(checkAllergenList('peanut')).toMatchObject({ ok: false, error: { code: 'VALIDATION_ERROR' } });
    expect(checkAllergenList(null)).toEqual({ ok: true, value: [] });
  });
});
