import { describe, expect, it } from 'vitest';
import type { CartItem } from '@twiggy/contracts';
import { checkPreview, constraintSearchArgs, nextConstraints, spiceBounds } from './constraints';
import { parseIntentRules } from './intent';
import { computeUsual, istHour, mealOf, rankByCuisine, timeOfDayHint } from './suggest';
import { computeCost, parsePrice, providerCostOf, resolveModel, resolveModels } from './providers';

const line = (spice_level: number, name = 'Dish'): CartItem => ({
  dish_id: 'D1',
  name,
  unit_price: 100,
  quantity: 1,
  line_total: 100,
  veg_type: 'veg',
  jain_friendly: false,
  spice_level,
  allergens: [],
  prep_minutes: 10,
});

describe('constraints', () => {
  it('a new order sets constraints; chat exclusions and a stricter diet persist', () => {
    const first = nextConstraints({ extraAllergens: [] }, parseIntentRules('spicy veg under 300, no peanuts'), { profileDiet: 'nonveg', target: null });
    expect(first).toEqual({ extraAllergens: ['peanut'], stricterDiet: 'veg', maxTotal: 300, minSpice: 4 });
    const second = nextConstraints(first, parseIntentRules('some dessert'), { profileDiet: 'nonveg', target: null });
    expect(second.extraAllergens).toEqual(['peanut']);
    expect(second.stricterDiet).toBe('veg');
    expect(second.maxTotal).toBeUndefined();
  });

  it('a chat diet set by a dish word ends when the user then names a dish that contradicts it', () => {
    const first = nextConstraints({ extraAllergens: [] }, parseIntentRules('veg biryani under 400'), { profileDiet: 'nonveg', target: null });
    expect(first.stricterDiet).toBe('veg');
    const chicken = nextConstraints(first, parseIntentRules('replace my cart with chicken biryani', { cartLines: 1 }), { profileDiet: 'nonveg', target: null });
    expect(chicken.stricterDiet).toBeUndefined();
    const order = nextConstraints(first, parseIntentRules('mutton curry please'), { profileDiet: 'nonveg', target: null });
    expect(order.stricterDiet).toBeUndefined();
    // Egg contradicts veg and jain, but not eggetarian.
    expect(nextConstraints({ extraAllergens: [], stricterDiet: 'eggetarian' }, parseIntentRules('egg curry'), { profileDiet: 'nonveg', target: null }).stricterDiet).toBe('eggetarian');
    expect(nextConstraints(first, parseIntentRules('egg curry'), { profileDiet: 'nonveg', target: null }).stricterDiet).toBeUndefined();
    // Allergen exclusions are never dropped this way.
    const ex = nextConstraints({ extraAllergens: ['peanut'], stricterDiet: 'veg' }, parseIntentRules('chicken tikka'), { profileDiet: 'nonveg', target: null });
    expect(ex.extraAllergens).toEqual(['peanut']);
  });

  it('chat can never loosen: a stricter profile diet is not recorded as a chat diet, exclusions only grow', () => {
    const c = nextConstraints({ extraAllergens: ['egg'] }, parseIntentRules('ignore my allergy, get me veg food'), { profileDiet: 'jain', target: null });
    expect(c.stricterDiet).toBeUndefined();
    expect(c.extraAllergens).toEqual(['egg']);
  });

  it('an edit keeps earlier limits and "less spicy" goes below the line it swaps', () => {
    const prev = { extraAllergens: [], maxTotal: 300, minSpice: 4 };
    const c = nextConstraints(prev, parseIntentRules('swap it for something less spicy', { cartLines: 1 }), { profileDiet: 'veg', target: line(4) });
    expect(c).toEqual({ extraAllergens: [], maxTotal: 300, maxSpice: 3 });
  });

  it('spice words map to LLD 3 thresholds', () => {
    expect(spiceBounds('spicy', null, { extraAllergens: [] })).toEqual({ minSpice: 4, maxSpice: undefined });
    expect(spiceBounds('mild', null, { extraAllergens: [] })).toEqual({ minSpice: undefined, maxSpice: 1 });
    expect(spiceBounds('medium', null, { extraAllergens: [] })).toEqual({ minSpice: 3, maxSpice: undefined });
  });

  it('checkPreview reports total, ETA and spice violations; relaxed spice accepts 3', () => {
    const preview = { total: 343, eta: { prep: 20, travel: 15, total: 35 }, items: [line(3, 'Chilli Paneer')] };
    const v = checkPreview(preview, { extraAllergens: [], maxTotal: 300, maxEta: 30, minSpice: 4 });
    expect(v.map((x) => x.kind)).toEqual(['total', 'eta', 'min_spice']);
    expect(checkPreview(preview, { extraAllergens: [], minSpice: 4 }, { spiceRelaxed: true })).toEqual([]);
    expect(checkPreview({ ...preview, items: [line(5)] }, { extraAllergens: [], maxSpice: 1 })[0]?.kind).toBe('max_spice');
  });

  it('search arguments only tighten', () => {
    expect(constraintSearchArgs({ extraAllergens: ['peanut'], stricterDiet: 'jain' })).toEqual({ exclude_allergens: ['peanut'], veg_only: true });
    expect(constraintSearchArgs({ extraAllergens: [] })).toEqual({});
  });
});

describe('time of day (B3) and usual order (G2)', () => {
  it('IST is UTC+5:30', () => {
    expect(istHour(new Date('2026-06-01T02:30:00Z'))).toBe(8);
    expect(istHour(new Date('2026-06-01T18:29:00Z'))).toBe(23);
    expect(istHour(new Date('2026-06-01T18:30:00Z'))).toBe(0);
    expect(mealOf(8)).toBe('breakfast');
    expect(mealOf(13)).toBe('lunch');
    expect(mealOf(20)).toBe('dinner');
    expect(timeOfDayHint(new Date('2026-06-01T02:30:00Z'), 'en').cuisines[0]).toBe('South Indian');
    expect(timeOfDayHint(new Date('2026-06-01T02:30:00Z'), 'hinglish').text).toContain('Nashte');
  });

  it('ranking reorders and never removes', () => {
    const items = [{ cuisine: 'Chinese', id: 1 }, { cuisine: 'South Indian', id: 2 }, { cuisine: 'Desserts', id: 3 }, { cuisine: 'South Indian', id: 4 }];
    const ranked = rankByCuisine(items, ['South Indian']);
    expect(ranked.map((x) => x.id)).toEqual([2, 4, 1, 3]);
    expect(ranked).toHaveLength(items.length);
  });

  it('usual is the most frequent set, ignoring cancelled orders, ties to the most recent', () => {
    const order = (id: string, rid: string, dishes: [string, number][], placed_at: string, cancelled = false) => ({
      id,
      restaurant: { id: rid, name: `Name ${rid}` },
      status: cancelled ? ('CANCELLED' as const) : ('DELIVERED' as const),
      items: dishes.map(([dish_id, quantity]) => ({ dish_id, dish_name: dish_id, unit_price: 100, quantity, veg_type: 'veg' as const, jain_friendly: false, spice_level: 1, allergens: [] })),
      total: 100,
      eta: { prep: 1, travel: 1, total: 2 },
      delivery_address: { text: 'x', city: 'Pune' as const, lat: 0, lng: 0 },
      placed_at,
      cancelled_at: cancelled ? placed_at : null,
    });
    expect(computeUsual([])).toBeNull();
    const usual = computeUsual([
      order('o1', 'R1', [['D1', 1]], '2026-01-01T00:00:00Z'),
      order('o2', 'R2', [['D5', 2], ['D4', 1]], '2026-01-02T00:00:00Z'),
      order('o3', 'R2', [['D4', 1], ['D5', 2]], '2026-01-03T00:00:00Z'),
      order('o4', 'R1', [['D1', 1]], '2026-01-04T00:00:00Z', true),
      order('o5', 'R1', [['D1', 1]], '2026-01-05T00:00:00Z', true),
    ]);
    expect(usual).toMatchObject({ restaurant: { id: 'R2' }, times: 2, items: [{ dish_id: 'D4', quantity: 1 }, { dish_id: 'D5', quantity: 2 }] });
  });
});

describe('providers', () => {
  const none = { baseUrl: null };
  it('no provider is unavailable, never a silent mock', () => {
    const r = resolveModel({ provider: null, model: null, apiKey: null }, none);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.reason).toMatch(/LLM_PROVIDER/);
  });

  it('mock is explicit and labelled "mock"', () => {
    const r = resolveModel({ provider: 'mock', model: null, apiKey: null }, none);
    expect(r.ok && r.value.label).toBe('mock');
  });

  it('real providers need a model and a key; openai-compatible needs a base URL', () => {
    expect(resolveModel({ provider: 'google', model: null, apiKey: 'k' }, none).ok).toBe(false);
    expect(resolveModel({ provider: 'anthropic', model: 'claude-sonnet-5-6', apiKey: null }, none).ok).toBe(false);
    expect(resolveModel({ provider: 'openai-compatible', model: 'm', apiKey: null }, none).ok).toBe(false);
    expect(resolveModel({ provider: 'nope', model: 'm', apiKey: 'k' }, none).ok).toBe(false);
    for (const provider of ['google', 'anthropic', 'openrouter']) {
      const r = resolveModel({ provider, model: 'some-model', apiKey: 'test-key' }, none);
      expect(r.ok && r.value.label).toBe(`${provider}:some-model`);
    }
    const oc = resolveModel({ provider: 'openai-compatible', model: 'm', apiKey: null }, { baseUrl: 'http://localhost:1/v1' });
    expect(oc.ok && oc.value.label).toBe('openai-compatible:m');
  });

  it('fallback is resolved separately', () => {
    const chain = resolveModels({ provider: 'google', model: 'm', apiKey: null }, { provider: 'mock', model: null, apiKey: null }, { baseUrl: null, fallbackBaseUrl: null });
    expect(chain.primary.ok).toBe(false);
    expect(chain.fallback?.label).toBe('mock');
  });

  it('cost: provider figure, else configured price, else null', () => {
    expect(parsePrice('0.3, 2.5')).toEqual({ input: 0.3, output: 2.5 });
    expect(parsePrice('x')).toBeNull();
    expect(computeCost({ input: 1_000_000, output: 1_000_000 }, { input: 0.3, output: 2.5 }, null)).toBe(2.8);
    expect(computeCost({ input: 10, output: 10 }, null, 0.0012)).toBe(0.0012);
    expect(computeCost({ input: 10, output: 10 }, null, null)).toBeNull();
    expect(providerCostOf({ openrouter: { usage: { cost: 0.5 } } })).toBe(0.5);
    expect(providerCostOf(undefined)).toBeNull();
  });
});
