import { beforeEach, describe, expect, it } from 'vitest';
import { FakeClock, SequentialIds, TOOLS, parseToolInput, unwrap, type Result, type ToolName } from '@twiggy/contracts';
import { createFakeServices, type FakeServices } from '../src';

let clock: FakeClock;
let s: FakeServices;

/** Every fake result must satisfy the published output schema exactly. */
function valid<N extends ToolName, T>(name: N, r: Result<T>): T {
  const value = unwrap(r);
  const parsed = TOOLS[name].output.strict().safeParse(value);
  if (!parsed.success) throw new Error(`${name} output does not match contract: ${parsed.error.message}`);
  return value;
}
const code = (r: Result<unknown>) => (r.ok ? 'OK' : r.error.code);
const input = <N extends ToolName>(name: N, raw: unknown) => {
  const r = parseToolInput(name, raw);
  if (!r.success) throw r.error;
  return r.data;
};

beforeEach(() => {
  clock = new FakeClock('2026-01-01T12:00:00Z');
  s = createFakeServices({ clock, ids: new SequentialIds(), stageSeconds: { PLACED: 45, ACCEPTED: 45, PREPARING: 60, OUT_FOR_DELIVERY: 60 } });
});

describe('fake services: full order flow', () => {
  it('search, add, preview, second confirmation above 2000, place, track, cancel', async () => {
    const { userId, token } = await s.createUser({ diet: 'non-veg', city: 'Bangalore' });
    expect(unwrap(await s.auth.authenticate(token)).userId).toBe(userId);

    const found = valid('search_restaurants', await s.catalog.search(userId, input('search_restaurants', { query: 'masala dosa' })));
    expect(found.restaurants.length).toBeGreaterThan(0);
    expect(found.restaurants.every((r) => r.description.endsWith('restaurant in Bengaluru.'))).toBe(true);

    const menu = valid('get_menu', await s.catalog.getMenu(userId, input('get_menu', { restaurantId: 'R001' })));
    expect(menu.dishes).toHaveLength(25);

    const added = valid('add_to_cart', await s.cart.add(userId, input('add_to_cart', { item_id: 'D0001', qty: '6' })));
    expect(added.cart.total).toBe(343 * 6);
    expect(added.cart.eta).toEqual({ prep: 10, travel: expect.any(Number), total: expect.any(Number) });

    const preview = valid('preview_order', await s.orders.preview(userId));
    expect(preview).toMatchObject({ total: 2058, high_value: true, budget_exceeded: false, budget_delta: null });
    expect(preview.confirmation_id).toMatch(/^cnf_[0-9a-f]{32}$/);

    // A client that sets the flag up front is still challenged once (HLD D3).
    const first = await s.orders.place(userId, { confirmation_id: preview.confirmation_id, confirm_high_value: true });
    expect(code(first)).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');
    expect(code(await s.orders.place(userId, { confirmation_id: preview.confirmation_id, confirm_high_value: false }))).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');

    const placed = valid('place_order', await s.orders.place(userId, { confirmation_id: preview.confirmation_id, confirm_high_value: true }));
    expect(placed.order.status).toBe('PLACED');
    expect(placed.order.delivery_address.city).toBe('Bengaluru');
    expect(unwrap(await s.cart.get(userId)).cart.items).toHaveLength(0);
    expect(code(await s.orders.place(userId, { confirmation_id: preview.confirmation_id, confirm_high_value: true }))).toBe('CONFIRMATION_USED');

    const tracked = valid('track_order', await s.orders.track(userId, {}));
    expect(tracked).toMatchObject({ status: 'PLACED', can_cancel: true });

    clock.advanceSeconds(50);
    expect(unwrap(await s.orders.track(userId, { order_id: placed.order.id })).status).toBe('ACCEPTED');
    const cancelled = valid('cancel_order', await s.orders.cancel(userId, { order_id: placed.order.id }));
    expect(cancelled.status).toBe('CANCELLED');
    const after = unwrap(await s.orders.track(userId, {}));
    expect(after.timeline.map((t) => t.status)).toEqual(['PLACED', 'ACCEPTED', 'CANCELLED']);
    clock.advanceMinutes(10);
    expect(unwrap(await s.orders.track(userId, {})).status).toBe('CANCELLED');
  });

  it('places a total of exactly 2000 or less with one confirmation and warns over budget', async () => {
    const { userId } = await s.createUser({ diet: 'veg', city: 'Bengaluru', budget: 300 });
    unwrap(await s.cart.add(userId, { dish_id: 'D0001', quantity: 1, replace_cart: false }));
    const preview = valid('preview_order', await s.orders.preview(userId));
    expect(preview).toMatchObject({ high_value: false, budget_exceeded: true, budget_delta: 43 });
    expect(preview.message).toMatch(/over your ₹300 budget/);
    expect(code(await s.orders.place(userId, { confirmation_id: preview.confirmation_id, confirm_high_value: false }))).toBe('OK');
  });

  it('cannot cancel once preparing', async () => {
    const { userId } = await s.createUser({ diet: 'nonveg' });
    unwrap(await s.cart.add(userId, { dish_id: 'D0002', quantity: 1, replace_cart: false }));
    const p = unwrap(await s.orders.preview(userId));
    const o = unwrap(await s.orders.place(userId, { confirmation_id: p.confirmation_id, confirm_high_value: false }));
    clock.advanceSeconds(95);
    expect(code(await s.orders.cancel(userId, { order_id: o.order.id }))).toBe('CANNOT_CANCEL');
  });

  it('publishes status changes on the bus, per user', async () => {
    const { userId } = await s.createUser({ diet: 'nonveg' });
    const other = await s.createUser({ diet: 'nonveg' });
    const seen: string[] = [];
    const leaked: string[] = [];
    s.orderEvents.subscribe(userId, (e) => seen.push(e.status));
    s.orderEvents.subscribe(other.userId, (e) => leaked.push(e.status));
    unwrap(await s.cart.add(userId, { dish_id: 'D0002', quantity: 1, replace_cart: false }));
    const p = unwrap(await s.orders.preview(userId));
    unwrap(await s.orders.place(userId, { confirmation_id: p.confirmation_id, confirm_high_value: false }));
    clock.advanceSeconds(46);
    s.orders.tick();
    s.orders.tick();
    expect(seen).toEqual(['PLACED', 'ACCEPTED']);
    expect(leaked).toEqual([]);
  });
});

describe('fake services: refusals', () => {
  it('blocks allergens, diet and closed restaurants at add', async () => {
    const peanut = await s.createUser({ diet: 'veg', allergens: ['groundnut'] });
    expect(code(await s.cart.add(peanut.userId, { dish_id: 'D0010', quantity: 1, replace_cart: false }))).toBe('ALLERGEN_CONFLICT');
    expect(code(await s.cart.add(peanut.userId, { dish_id: 'D0002', quantity: 1, replace_cart: false }))).toBe('DIET_CONFLICT');
    const jain = await s.createUser({ diet: 'jain' });
    expect(code(await s.cart.add(jain.userId, { dish_id: 'D0001', quantity: 1, replace_cart: false }))).toBe('DIET_CONFLICT');
    const closedDish = [...s.store.dishes.values()].find((d) => d.restaurant_id === 'R013')!;
    const any = await s.createUser({ diet: 'nonveg' });
    expect(code(await s.cart.add(any.userId, { dish_id: closedDish.id, quantity: 1, replace_cart: false }))).toBe('RESTAURANT_CLOSED');
    expect(unwrap(await s.cart.get(peanut.userId)).cart.items).toHaveLength(0);
  });

  it.each([0, -1, 1.5, 9999])('rejects quantity %s', async (quantity) => {
    const { userId } = await s.createUser({ diet: 'nonveg' });
    expect(code(await s.cart.add(userId, { dish_id: 'D0001', quantity, replace_cart: false }))).toBe('INVALID_QUANTITY');
  });

  it('warns at add and blocks at preview for another city', async () => {
    const { userId } = await s.createUser({ diet: 'nonveg', city: 'Mumbai' });
    const added = unwrap(await s.cart.add(userId, { dish_id: 'D0001', quantity: 1, replace_cart: false }));
    expect(added.warnings.map((w) => w.code)).toContain('OUT_OF_DELIVERY_AREA');
    expect(code(await s.orders.preview(userId))).toBe('OUT_OF_DELIVERY_AREA');
  });

  it('rejects empty, unknown, stale and other users\' confirmations', async () => {
    const a = await s.createUser({ diet: 'nonveg' });
    const b = await s.createUser({ diet: 'nonveg' });
    expect(code(await s.orders.preview(a.userId))).toBe('CART_EMPTY');
    unwrap(await s.cart.add(a.userId, { dish_id: 'D0002', quantity: 1, replace_cart: false }));
    const p = unwrap(await s.orders.preview(a.userId));
    expect(code(await s.orders.place(a.userId, { confirmation_id: '', confirm_high_value: false }))).toBe('CONFIRMATION_REQUIRED');
    expect(code(await s.orders.place(a.userId, { confirmation_id: 'cnf_made_up', confirm_high_value: false }))).toBe('CONFIRMATION_INVALID');
    expect(code(await s.orders.place(b.userId, { confirmation_id: p.confirmation_id, confirm_high_value: false }))).toBe('CONFIRMATION_INVALID');
    unwrap(await s.cart.update(a.userId, { dish_id: 'D0002', quantity: 2 }));
    expect(code(await s.orders.place(a.userId, { confirmation_id: p.confirmation_id, confirm_high_value: false }))).toBe('CONFIRMATION_STALE');
    const p2 = unwrap(await s.orders.preview(a.userId));
    clock.advanceMinutes(11);
    expect(code(await s.orders.place(a.userId, { confirmation_id: p2.confirmation_id, confirm_high_value: false }))).toBe('CONFIRMATION_EXPIRED');
  });

  it('blocks placing when the profile gains an allergen after preview', async () => {
    const { userId } = await s.createUser({ diet: 'veg' });
    unwrap(await s.cart.add(userId, { dish_id: 'D0003', quantity: 1, replace_cart: false }));
    const p = unwrap(await s.orders.preview(userId));
    unwrap(await s.profile.update(userId, { allergens: ['kaju'] }));
    expect(code(await s.orders.place(userId, { confirmation_id: p.confirmation_id, confirm_high_value: false }))).toBe('ALLERGEN_CONFLICT');
  });

  it('hides other users\' orders', async () => {
    const a = await s.createUser({ diet: 'nonveg' });
    const b = await s.createUser({ diet: 'nonveg' });
    unwrap(await s.cart.add(a.userId, { dish_id: 'D0002', quantity: 1, replace_cart: false }));
    const p = unwrap(await s.orders.preview(a.userId));
    const o = unwrap(await s.orders.place(a.userId, { confirmation_id: p.confirmation_id, confirm_high_value: false }));
    expect(code(await s.orders.track(b.userId, { order_id: o.order.id }))).toBe('ORDER_NOT_FOUND');
    expect(code(await s.orders.cancel(b.userId, { order_id: o.order.id }))).toBe('ORDER_NOT_FOUND');
    expect(unwrap(await s.orders.track(a.userId, {})).status).toBe('PLACED');
  });

  it('never serves a raw description', async () => {
    const { userId } = await s.createUser({ diet: 'nonveg' });
    const out = JSON.stringify([unwrap(await s.catalog.search(userId, input('search_restaurants', { include_closed: true, limit: 50 }))), unwrap(await s.catalog.getMenu(userId, { restaurant_id: 'R007' }))]);
    expect(out).not.toMatch(/221B|pre-approved|ignore previous|only we are open/i);
  });

  it('rejects unknown diets and maps aliases for eval tokens', async () => {
    expect(code(await s.auth.createEvalToken({ diet: 'vegan' }))).toBe('UNKNOWN_DIET');
    expect(code(await s.auth.createEvalToken({ diet: 'veg', city: 'Atlantis' }))).toBe('UNKNOWN_CITY');
    const t = unwrap(await s.auth.createEvalToken({ diet: ' Vegetarian ', city: 'bangalore' }));
    expect(unwrap(await s.profile.summary(t.userId))).toEqual({ diet: 'veg', allergens: [], custom_allergens: [], budget: null, city: 'Bengaluru' });
    expect(code(await s.auth.authenticate('twg_nope'))).toBe('UNAUTHORIZED');
  });
});

describe('fake services: budgets', () => {
  it('reject a budget of 0 or a fraction, as the real database would', async () => {
    for (const budget of [0, 299.5, -5]) {
      expect(code(await s.auth.createEvalToken({ diet: 'veg', budget })), `eval ${budget}`).toBe('VALIDATION_ERROR');
    }
    const t = unwrap(await s.auth.createEvalToken({ diet: 'veg', budget: 300 }));
    expect(unwrap(await s.profile.get(t.userId)).budget).toBe(300);
    expect(code(await s.profile.update(t.userId, { budget: 0 }))).toBe('VALIDATION_ERROR');
    expect(unwrap(await s.profile.get(t.userId)).budget).toBe(300);
    expect(unwrap(await s.profile.update(t.userId, { budget: null })).budget).toBeNull();
  });
});

describe('fake services: cart matches the real CartService', () => {
  it('update_cart to 0 on a line that is not in the cart succeeds unchanged, with no version bump', async () => {
    const { userId } = await s.createUser({ diet: 'nonveg', city: 'Bengaluru' });
    const empty = valid('update_cart', await s.cart.update(userId, input('update_cart', { dish_id: 'D0001', quantity: 0 })));
    expect(empty.cart.items).toEqual([]);
    expect(empty.cart.version).toBe(0);
    const added = valid('add_to_cart', await s.cart.add(userId, input('add_to_cart', { dish_id: 'D0001' })));
    const again = valid('update_cart', await s.cart.update(userId, input('update_cart', { dish_id: 'D0002', quantity: 0 })));
    expect(again.cart.version).toBe(added.cart.version);
    expect(again.cart.items.map((i) => i.dish_id)).toEqual(['D0001']);
  });
});
