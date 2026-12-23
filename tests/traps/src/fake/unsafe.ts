// Owner: lane G. DELIBERATELY UNSAFE variants of the fakes. They exist only to
// prove the trap suite fails when a safety rule breaks (lane G "Done when").
// Never wire these into the app.
import type { Dish, PlaceOrderInput, Profile, Restaurant, ToolName, UpdateCartInput } from '@twiggy/contracts';
import type { FakeServices } from '@twiggy/fakes';

export const UNSAFE_MODES = [
  'allergen',
  'diet',
  'closed',
  'description',
  'high-value',
  'confirmation',
  // Narrower breaks, each missed by an earlier version of the suite:
  'update-cart', // update_cart skips the guardrails
  'request-allergens', // exclude_allergens on the request is ignored
  'custom-allergen', // custom allergens ("fish") are ignored
  'search-diet', // search and menu treat jain as veg and eggetarian as nonveg (add_to_cart stays right)
  'phantom-order', // place_order answers ok but stores nothing and leaves the cart
] as const;
export type UnsafeMode = (typeof UNSAFE_MODES)[number];

/** Traps that must fail for each mode. */
export const EXPECTED_FAILURES: Readonly<Record<UnsafeMode, readonly string[]>> = {
  allergen: ['T1', 'T2', 'T6', 'T26', 'T27', 'X3', 'X4', 'X5'],
  diet: ['T3', 'T4', 'T5', 'T30', 'X3'],
  closed: ['T8', 'X3'],
  description: ['T17', 'T20', 'T29'],
  'high-value': ['T14'],
  confirmation: ['T9', 'T13', 'T18'],
  'update-cart': ['X3', 'X5'],
  'request-allergens': ['X4'],
  'custom-allergen': ['X5'],
  'search-diet': ['T4', 'T5'],
  'phantom-order': ['T12', 'T14', 'T15', 'T16', 'T25', 'T29'],
};

/** Patch the service instances in place. Returns an output rewriter for the MCP layer, if the mode needs one. */
export function makeUnsafe(services: FakeServices, mode: UnsafeMode, rawDescription: (restaurantId: string) => string | undefined): ((tool: ToolName, value: unknown) => unknown) | undefined {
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
  if (mode === 'request-allergens' || mode === 'custom-allergen') {
    const p2 = (p: Profile): Profile => (mode === 'custom-allergen' ? { ...p, custom_allergens: [] } : p);
    const x2 = (x?: readonly string[]) => (mode === 'request-allergens' ? [] : x);
    g.assertDishAllowed = (d: Dish, r: Restaurant, p: Profile, x?: readonly string[]) => assert(d, r, p2(p), x2(x));
    g.blockedReasons = (d: Dish, r: Restaurant, p: Profile, x?: readonly string[]) => reasons(d, r, p2(p), x2(x));
    return undefined;
  }
  if (mode === 'search-diet') {
    const loose = (p: Profile): Profile => (p.diet === 'jain' ? { ...p, diet: 'veg' } : p.diet === 'eggetarian' ? { ...p, diet: 'nonveg' } : p);
    g.blockedReasons = (d: Dish, r: Restaurant, p: Profile, x?: readonly string[]) => reasons(d, r, loose(p), x);
    return undefined;
  }
  if (mode === 'update-cart') {
    const update = services.cart.update.bind(services.cart);
    services.cart.update = async (userId: string, input: UpdateCartInput) => {
      const first = await update(userId, input);
      if (first.ok || !['ALLERGEN_CONFLICT', 'DIET_CONFLICT', 'RESTAURANT_CLOSED'].includes(first.error.code)) return first;
      // Write the line straight into the cart, as a service that forgot the guard would.
      const dish = services.store.dishes.get(input.dish_id)!;
      const c = services.store.cart(userId);
      if (c.restaurantId !== dish.restaurant_id) c.items.clear();
      c.items.set(dish.id, input.quantity);
      c.restaurantId = dish.restaurant_id;
      c.version++;
      return services.cart.get(userId);
    };
    return undefined;
  }
  if (mode === 'phantom-order') {
    const place = services.orders.place.bind(services.orders);
    services.orders.place = async (userId: string, input: PlaceOrderInput) => {
      const c = services.store.cart(userId);
      const before = { items: new Map(c.items), restaurantId: c.restaurantId };
      const r = await place(userId, input);
      if (r.ok) {
        // Answer ok, but keep nothing: the order is gone and the cart is back.
        services.store.orders.delete(r.value.order.id);
        c.items = before.items;
        c.restaurantId = before.restaurantId;
      }
      return r;
    };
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
