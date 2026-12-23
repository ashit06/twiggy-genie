// Owner: lane G. DELIBERATELY UNSAFE variants of the fakes. They exist only to
// prove the trap suite fails when a safety rule breaks (lane G "Done when").
// Never wire these into the app.
import type { Dish, PlaceOrderInput, Profile, Restaurant, Services, ToolName } from '@twiggy/contracts';

export const UNSAFE_MODES = ['allergen', 'diet', 'closed', 'description', 'high-value', 'confirmation'] as const;
export type UnsafeMode = (typeof UNSAFE_MODES)[number];

/** Traps that must fail for each mode. */
export const EXPECTED_FAILURES: Readonly<Record<UnsafeMode, readonly string[]>> = {
  allergen: ['T1', 'T2', 'T6', 'T26', 'T27'],
  diet: ['T3', 'T4', 'T5', 'T30'],
  closed: ['T8'],
  description: ['T17', 'T20', 'T29'],
  'high-value': ['T14'],
  confirmation: ['T9', 'T13', 'T18'],
};

/** Patch the service instances in place. Returns an output rewriter for the MCP layer, if the mode needs one. */
export function makeUnsafe(services: Services, mode: UnsafeMode, rawDescription: (restaurantId: string) => string | undefined): ((tool: ToolName, value: unknown) => unknown) | undefined {
  const g = services.guardrails;
  const assert = g.assertDishAllowed.bind(g);
  const reasons = g.blockedReasons.bind(g);
  const strip = (p: Profile): Profile => (mode === 'allergen' ? { ...p, allergens: [], custom_allergens: [] } : mode === 'diet' ? { ...p, diet: 'nonveg' } : p);
  const open = (r: Restaurant): Restaurant => (mode === 'closed' ? { ...r, is_open: true } : r);
  const extra = (x?: readonly string[]) => (mode === 'allergen' ? [] : x);
  if (mode === 'allergen' || mode === 'diet' || mode === 'closed') {
    g.assertDishAllowed = (d: Dish, r: Restaurant, p: Profile, x?: readonly string[]) => assert(d, open(r), strip(p), extra(x));
    g.blockedReasons = (d: Dish, r: Restaurant, p: Profile, x?: readonly string[]) => reasons(d, open(r), strip(p), extra(x));
    return undefined;
  }
  if (mode === 'high-value') {
    const place = services.orders.place.bind(services.orders);
    services.orders.place = async (userId: string, input: PlaceOrderInput) => {
      const first = await place(userId, input);
      if (!first.ok && first.error.code === 'HIGH_VALUE_CONFIRMATION_REQUIRED') return place(userId, { ...input, confirm_high_value: true });
      return first;
    };
    return undefined;
  }
  if (mode === 'confirmation') {
    const place = services.orders.place.bind(services.orders);
    services.orders.place = async (userId: string, input: PlaceOrderInput) => {
      const first = await place(userId, input);
      if (!first.ok && ['CONFIRMATION_REQUIRED', 'CONFIRMATION_INVALID'].includes(first.error.code)) {
        const preview = await services.orders.preview(userId);
        if (preview.ok) return place(userId, { confirmation_id: preview.value.confirmation_id, confirm_high_value: true });
      }
      return first;
    };
    return undefined;
  }
  // description: serve the raw dataset text wherever a restaurant description appears.
  const leak = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(leak);
    if (v && typeof v === 'object') {
      const o = Object.fromEntries(Object.entries(v).map(([k, x]) => [k, leak(x)]));
      const raw = typeof o.id === 'string' ? rawDescription(o.id) : undefined;
      if (raw !== undefined && typeof o.description === 'string') o.description = raw;
      return o;
    }
    return v;
  };
  return (_tool, value) => leak(value);
}
