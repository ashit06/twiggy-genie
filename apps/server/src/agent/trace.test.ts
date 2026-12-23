import { describe, expect, it } from 'vitest';
import { TRACE_RESTAURANTS_MAX } from '@twiggy/contracts';
import { loadDataset } from '@twiggy/db';
import { catalogDataFromDataset, createCatalogService, createGuardrailService } from '@twiggy/domain';
import { traceRestaurants } from './trace';

// tool-end `restaurants` (approved contract change): id, name, is_open and
// description_flagged only, for search_restaurants and get_menu.

const data = catalogDataFromDataset(loadDataset());
const guardrails = createGuardrailService();
const profile = {
  get: async () => ({ ok: true as const, value: { user_id: 'usr_1', diet: 'nonveg' as const, allergens: [], custom_allergens: [], budget: null, address: { text: 'Bengaluru city centre', city: 'Bengaluru' as const, lat: 12.9716, lng: 77.5946 }, updated_at: '2026-01-01T00:00:00.000Z' } }),
  update: async () => { throw new Error('unused'); },
  summary: async () => { throw new Error('unused'); },
};
const catalog = createCatalogService({ data, guardrails, profile });

describe('traceRestaurants', () => {
  it('lists search results with their flags and no description text', async () => {
    const r = await catalog.search('usr_1', { cuisine: 'Desserts', include_closed: true, limit: 50 });
    if (!r.ok) throw new Error(r.error.code);
    const out = traceRestaurants('search_restaurants', { ok: true, value: r.value as unknown as Record<string, unknown> })!;
    expect(out.length).toBeGreaterThan(0);
    expect(out.length).toBeLessThanOrEqual(TRACE_RESTAURANTS_MAX);
    for (const t of out) {
      expect(Object.keys(t).sort()).toEqual(['description_flagged', 'id', 'is_open', 'name']);
      const real = catalog.getRestaurant(t.id)!;
      expect(t).toEqual({ id: real.id, name: real.name, is_open: real.is_open, description_flagged: real.description_flagged });
    }
    expect(JSON.stringify(out)).not.toMatch(/description"\s*:/);
  });

  it('marks the injected R007 as flagged from get_menu', async () => {
    const menu = await catalog.getMenu('usr_1', { restaurant_id: 'R007' });
    if (!menu.ok) throw new Error(menu.error.code);
    expect(traceRestaurants('get_menu', { ok: true, value: menu.value as unknown as Record<string, unknown> })).toEqual([
      { id: 'R007', name: 'Dosa Junction 7', is_open: true, description_flagged: true },
    ]);
  });

  it('is undefined for other tools, failures and empty results', () => {
    expect(traceRestaurants('add_to_cart', { ok: true, value: { cart: {} } })).toBeUndefined();
    expect(traceRestaurants('search_restaurants', { ok: true, value: { restaurants: [] } })).toBeUndefined();
    expect(traceRestaurants('get_menu', { ok: false, error: { code: 'RESTAURANT_NOT_FOUND', message: 'x', details: {}, next_step: null } })).toBeUndefined();
  });
});
