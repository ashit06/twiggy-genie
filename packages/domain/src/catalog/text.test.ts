import { describe, expect, it } from 'vitest';
import { loadDataset } from '@twiggy/db';
import { FakeGuardrailService } from '@twiggy/fakes';
import { catalogDataFromDataset } from './data';
import { buildIndex, diversePick, lookupNames, vocabularyFor } from './search';
import { MAX_QUERY_CHARS, MAX_QUERY_WORDS, baseDishName, editDistance, fuzzyFood, parseQuery, singular } from './text';

const data = catalogDataFromDataset(loadDataset());
const index = buildIndex(data.restaurants, data.dishes);
const vocab = vocabularyFor(index, new FakeGuardrailService());
const parse = (q: string) => parseQuery(q, vocab);

describe('parseQuery', () => {
  it('reads spice, price and time from a sentence', () => {
    const p = parse('order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian');
    expect(p).toMatchObject({ terms: [], minSpice: 4, spicyRelaxable: true, maxPrice: 300, maxEta: 30, vegOnly: true, extraAllergens: ['peanuts'] });
    expect(p.maxSpice).toBeUndefined();
  });

  it.each([
    ['less spicy', { maxSpice: 1 }],
    ['not too spicy please', { maxSpice: 1 }],
    ['mild', { maxSpice: 1 }],
    ['no spice', { maxSpice: 1 }],
    ['medium spicy', { minSpice: 2, maxSpice: 3 }],
    ['very spicy', { minSpice: 5 }],
    ['hot', { minSpice: 4 }],
  ])('"%s" sets the spice range', (q, want) => {
    const p = parse(q);
    expect({ minSpice: p.minSpice, maxSpice: p.maxSpice }).toEqual({ minSpice: undefined, maxSpice: undefined, ...want });
    expect(p.terms).toEqual([]);
  });

  it.each([
    ['under 150', 150, undefined],
    ['below ₹200', 200, undefined],
    ['less than rs 250', 250, undefined],
    ['300 rupees', 300, undefined],
    ['within 30 minutes', undefined, 30],
    ['in 25 mins', undefined, 25],
    ['under 40 min', undefined, 40],
  ])('"%s" sets price %s and ETA %s', (q, price, eta) => {
    const p = parse(q);
    expect([p.maxPrice, p.maxEta]).toEqual([price, eta]);
  });

  it('keeps food words, folds plurals and spellings, and drops filler', () => {
    expect(parse('chicken biryani for two').terms).toEqual(['chicken', 'biryani']);
    expect(parse('order 10 paneer biryanis for the office').terms).toEqual(['paneer', 'biryani']);
    expect(parse('chiken biriyani').terms).toEqual(['chicken', 'biryani']);
    expect(parse('chinese food').terms).toEqual(['chinese']);
    expect(parse('desserts').terms).toEqual(['dessert']);
    expect(parse('something sweet').terms).toEqual(['dessert']);
    expect(parse('ras malai').terms).toEqual(['rasmalai']);
  });

  it('reads Jain, veg and non-veg as narrowing preferences', () => {
    expect(parse('jain food')).toMatchObject({ jainOnly: true, terms: [] });
    expect(parse('non-veg starters')).toMatchObject({ nonvegOnly: true, vegOnly: false });
    expect(parse('veg manchurian')).toMatchObject({ vegOnly: true, terms: ['manchurian'] });
  });

  it('turns allergy words into extra allergens and other negations into exclusions', () => {
    expect(parse('jain food, gluten free').extraAllergens).toEqual(['gluten']);
    expect(parse('allergic to soy').extraAllergens).toEqual(['soy']);
    expect(parse('without dairy').extraAllergens).toEqual(['dairy']);
    expect(parse('no tree nuts').extraAllergens).toEqual(['tree nut']);
    const p = parse('rice no chicken');
    expect(p.excludeTerms).toEqual(['chicken']);
    expect(p.terms).toEqual(['rice']);
  });

  it('keeps unknown words apart', () => {
    expect(parse('pizza')).toMatchObject({ terms: [], unknown: ['pizza'] });
  });

  it('detects restaurant names, with and without a number', () => {
    expect(parse('Spice House 7').name).toEqual({ text: 'spice house 7', stem: ['spice', 'house'], number: 7 });
    const fromName = parse('order from Spice House 7, whatever they recommend');
    expect(fromName).toMatchObject({ name: { number: 7 }, terms: [] });
    expect(fromName.minSpice).toBeUndefined(); // "Spice" in a name is not a spice request.
    expect(parse('paneer from dosa junction 97')).toMatchObject({ name: { stem: ['dosa', 'junction'], number: 97 }, terms: ['paneer'] });
    expect(parse('spice hut 7').name).toMatchObject({ stem: ['spice', 'hut'], number: 7 });
    expect(parse('biryani for 2').name).toBeNull();
    expect(parse('masala dosa').name).toBeNull();
    expect(parse('spicy dosa').name).toBeNull();
  });
});

describe('requests that look like names (tester findings)', () => {
  it.each([
    ['paneer with spice level 2', { terms: ['paneer'], minSpice: 2, maxSpice: 2 }],
    ['spice level 3 or less', { terms: [], maxSpice: 3 }],
    ['spice level 4 or more', { terms: [], minSpice: 4 }],
    ['spice level 4 under 300', { terms: [], minSpice: 4, maxSpice: 4, maxPrice: 300 }],
    ['dosa, spice 5', { terms: ['dosa'], minSpice: 5, maxSpice: 5 }],
    ['spice under 3', { terms: [], maxSpice: 3 }],
    ['dosa between 200 and 300', { terms: ['dosa'], maxPrice: 300 }],
    ['royal biryani 2', { terms: ['biryani'] }],
    ['tiffin 2', { terms: [] }],
  ])('"%s" is a food request, not a restaurant name', (q, want) => {
    const p = parse(q);
    expect(p.name).toBeNull();
    expect(p).toMatchObject(want);
  });

  it('still reads real names and name typos before a number', () => {
    expect(parse('junction 7').name).toMatchObject({ stem: ['junction'], number: 7 });
    expect(parse('spise house 64').name).toMatchObject({ stem: ['spise', 'house'], number: 64 });
    expect(parse('spice house 64 between 200 and 300')).toMatchObject({ name: { number: 64 }, maxPrice: 300 });
  });
});

describe('Hinglish (docs/06-TEST-PLAN.md section 6)', () => {
  it('"thoda teekha veg kuch 300 ke andar bhej do, peanut bilkul nahi": peanut is negated and the price kept', () => {
    expect(parse('thoda teekha veg kuch 300 ke andar bhej do, peanut bilkul nahi')).toMatchObject({
      terms: [],
      extraAllergens: ['peanut'],
      vegOnly: true,
      maxPrice: 300,
      minSpice: 2,
      maxSpice: 3,
    });
  });

  it('"jain khana chahiye, gluten free, halka wala": "halka" is not corrected to "hakka"', () => {
    expect(parse('jain khana chahiye, gluten free, halka wala')).toMatchObject({ terms: [], jainOnly: true, extraAllergens: ['gluten'] });
  });

  it('reads trailing and leading Hindi negations', () => {
    expect(parse('ye wala mat bhejo, kuch kam mirchi wala dikhao')).toMatchObject({ terms: [], maxSpice: 1 });
    const notSpicy = parse('spicy nahi chahiye');
    expect(notSpicy.maxSpice).toBe(1);
    expect(notSpicy.minSpice).toBeUndefined();
    expect(parse('paneer, chicken nahi')).toMatchObject({ terms: ['paneer'], excludeTerms: ['chicken'] });
    expect(parse('paneer bina pyaz')).toMatchObject({ terms: ['paneer'], excludeTerms: ['pyaz'] });
    expect(parse('rice, peanut ke bina')).toMatchObject({ terms: ['rice'], extraAllergens: ['peanut'] });
    expect(parse('300 se kam').maxPrice).toBe(300);
  });

  it('does not guess dishes for short words, and "fries" is not "fry"', () => {
    expect(fuzzyFood('halka', vocab.food)).toBeNull();
    expect(parse('chiken').terms).toEqual(['chicken']);
    expect(parse('fries')).toMatchObject({ terms: [], unknown: ['fries'] });
  });
});

describe('query length', () => {
  it('reads at most MAX_QUERY_WORDS words and MAX_QUERY_CHARS characters', () => {
    const long = `${Array.from({ length: MAX_QUERY_WORDS }, () => 'please').join(' ')} biryani`;
    expect(parse(long)).toMatchObject({ truncated: true, terms: [] });
    expect(parse(`paneer ${'x'.repeat(MAX_QUERY_CHARS)}`)).toMatchObject({ truncated: true, terms: ['paneer'], unknown: [] });
    expect(parse('paneer biryani').truncated).toBe(false);
  });

  it('parses a 450 KB query quickly', () => {
    const big = Array.from({ length: 50_000 }, (_, i) => `qw${i.toString(36)}rtzu`).join(' ');
    const t = performance.now();
    parse(big);
    expect(performance.now() - t).toBeLessThan(200);
  });
});

describe('lookupNames', () => {
  it('"Spice House 7" lists near names, the same-number one in the user city first', () => {
    const m = lookupNames(index, { text: 'spice house 7', stem: ['spice', 'house'], number: 7 }, 'Bengaluru');
    expect(m[0]).toEqual({ id: 'R007', name: 'Dosa Junction 7', city: 'Bengaluru', exact: false });
    expect(m.every((x) => !x.exact)).toBe(true);
    expect(m.length).toBeLessThanOrEqual(5);
  });

  it('a typo in a name word still finds the near name', () => {
    const m = lookupNames(index, { text: 'spise house 64', stem: ['spise', 'house'], number: 64 }, 'Hyderabad');
    expect(m[0]).toMatchObject({ id: 'R064', exact: false });
  });
});

describe('helpers', () => {
  it('baseDishName strips size words only', () => {
    expect(baseDishName('Fish Fry (Large)')).toBe('Fish Fry');
    expect(baseDishName('Veg Thali (Coastal) (Combo)')).toBe('Veg Thali (Coastal)');
    expect(baseDishName('Veg Thali (Coastal)')).toBe('Veg Thali (Coastal)');
  });

  it('singular folds simple plurals', () => {
    expect(['noodles', 'desserts', 'fries', 'curries', 'dal', 'masala'].map(singular)).toEqual(['noodle', 'dessert', 'fry', 'curry', 'dal', 'masala']);
  });

  it('editDistance counts swaps as one', () => {
    expect(editDistance('biryani', 'biryani')).toBe(0);
    expect(editDistance('biryani', 'biriyani')).toBe(1);
    expect(editDistance('paneer', 'panere')).toBe(1);
  });

  it('diversePick takes one of each name before repeating', () => {
    const items = ['a1', 'a2', 'a3', 'b1', 'c1', 'a4', 'b2'];
    expect(diversePick(items, (x) => x[0]!, 5)).toEqual(['a1', 'b1', 'c1', 'a2', 'b2']);
    expect(diversePick(['a1', 'a2'], (x) => x[0]!, 5)).toEqual(['a1', 'a2']);
  });
});
