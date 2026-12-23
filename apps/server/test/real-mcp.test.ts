import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CONFIRMATION_TTL_MIN, HIGH_VALUE_LIMIT, TrackOrderOutputSchema, ErrorBodySchema } from '@twiggy/contracts';
import {
  confirmationUsed,
  evalTokenHttp,
  findDish,
  mcpClient,
  mcpTokenHttp,
  orderCount,
  signupHttp,
  startRealServer,
  totalOrders,
  updateProfileHttp,
  userIdOf,
  type Mcp,
  type RealServer,
} from './real-harness';

// SERVICES=real through the public surfaces only: REST for sign-up, profile
// and tokens, a real MCP client over a real socket for ordering. PGlite.

let s: RealServer;
beforeAll(async () => {
  s = await startRealServer();
});
afterAll(async () => {
  await s?.close();
});

async function previewOf(m: Mcp, args: Record<string, unknown>, quantity = 1) {
  const { dish } = await findDish(m, args);
  await m.ok('add_to_cart', { dish_id: dish.id, quantity });
  const preview = await m.ok('preview_order');
  return { dish, preview };
}

describe('full order with SERVICES=real', () => {
  it('signup, profile, MCP token, then search, add, preview, place, track, cancel', async () => {
    const user = await signupHttp(s, { diet: 'veg', city: 'Bengaluru' });
    const profile = await updateProfileHttp(s, user, { allergens: ['peanut'], address_text: '12 MG Road, Bengaluru' });
    expect(profile.allergens).toContain('peanut');
    const token = await mcpTokenHttp(s, user);
    const m = await mcpClient(s, token);
    try {
      expect(await m.ok('get_profile')).toMatchObject({ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
      const { dish, restaurant } = await findDish(m, { query: 'dosa' });
      expect(dish.veg_type).toBe('veg');
      expect(dish.allergens).not.toContain('peanut');
      const menu = await m.ok('get_menu', { restaurant_id: restaurant.id });
      expect(menu.dishes).toHaveLength(25);

      const added = await m.ok('add_to_cart', { dish_id: dish.id, quantity: 2 });
      expect(added.cart.items).toEqual([expect.objectContaining({ dish_id: dish.id, quantity: 2 })]);
      expect((await m.ok('view_cart')).cart.total).toBe(dish.price * 2);

      const preview = await m.ok('preview_order');
      expect(preview.confirmation_id).toMatch(/^cnf_[0-9a-f]{32}$/);
      expect(preview.total).toBe(dish.price * 2);
      expect(preview.delivery_address.text).toBe('12 MG Road, Bengaluru');
      expect(await orderCount(s, user.userId)).toBe(0);

      const placed = await m.ok('place_order', { confirmation_id: preview.confirmation_id });
      expect(placed.order.status).toBe('PLACED');
      expect(placed.order.total).toBe(preview.total);
      expect(await orderCount(s, user.userId)).toBe(1);
      expect((await m.ok('view_cart')).cart.items).toEqual([]);

      const tracked = await m.ok('track_order', { order_id: placed.order.id });
      expect(tracked.status).toBe('PLACED');
      expect(tracked.can_cancel).toBe(true);
      expect((await m.ok('track_order')).order.id).toBe(placed.order.id); // latest by default

      // The same order over REST with the session cookie.
      const rest = await fetch(`${s.base}/api/orders/${placed.order.id}`, { headers: { cookie: user.cookie } });
      expect(rest.status).toBe(200);
      expect(TrackOrderOutputSchema.parse(await rest.json()).order.id).toBe(placed.order.id);

      const cancelled = await m.ok('cancel_order', { order_id: placed.order.id });
      expect(cancelled.status).toBe('CANCELLED');
      expect((await m.ok('track_order', { order_id: placed.order.id })).status).toBe('CANCELLED');
      expect((await m.fail('place_order', { confirmation_id: preview.confirmation_id })).code).toBe('CONFIRMATION_USED');
      expect(await orderCount(s, user.userId)).toBe(1);
    } finally {
      await m.close();
    }
  });

  it('the same flow with an /api/eval/token user (aliases normalised, city centre address)', async () => {
    const token = await evalTokenHttp(s, { diet: 'Non-Veg', allergens: ['nuts'], city: 'Bombay', budget: 800 });
    const userId = await userIdOf(s, token);
    const m = await mcpClient(s, token);
    try {
      expect(await m.ok('get_profile')).toMatchObject({ diet: 'nonveg', city: 'Mumbai', budget: 800 });
      const { dish, preview } = await previewOf(m, { query: 'biryani', max_price: 400 });
      expect(dish.allergens).not.toContain('peanut');
      expect(dish.allergens).not.toContain('tree_nut');
      expect(preview.delivery_address.city).toBe('Mumbai');
      const placed = await m.ok('place_order', { confirmation_id: preview.confirmation_id });
      expect((await m.ok('track_order')).order.id).toBe(placed.order.id);
      expect((await m.ok('cancel_order', { order_id: placed.order.id })).status).toBe('CANCELLED');
      expect(await orderCount(s, userId)).toBe(1);
    } finally {
      await m.close();
    }
  });

  it('the MCP gate refuses session tokens and unknown tokens; REST refuses MCP tokens on session-only routes', async () => {
    const user = await signupHttp(s, { diet: 'veg' });
    const session = user.cookie.split('=')[1]!;
    for (const token of [session, 'twg_unknown_token_value_123456789012345678901']) {
      const res = await fetch(`${s.base}/mcp`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: '{}' });
      expect(res.status).toBe(401);
    }
    const mcp = await mcpTokenHttp(s, user);
    const res = await fetch(`${s.base}/api/orders`, { headers: { authorization: `Bearer ${mcp}` } });
    expect(res.status).toBe(401);
    expect(ErrorBodySchema.parse(await res.json()).error.code).toBe('UNAUTHORIZED');
  });
});

describe('place_order refuses every bad confirmation, and no order is created', () => {
  it('without, empty, wrong, another user\'s, reused and expired confirmation ids', async () => {
    const tokenA = await evalTokenHttp(s, { diet: 'veg', city: 'Pune' });
    const tokenB = await evalTokenHttp(s, { diet: 'veg', city: 'Pune' });
    const [a, b] = await Promise.all([mcpClient(s, tokenA), mcpClient(s, tokenB)]);
    const [userA, userB] = await Promise.all([userIdOf(s, tokenA), userIdOf(s, tokenB)]);
    try {
      const { preview } = await previewOf(a, { query: 'noodles' });
      const before = await totalOrders(s);

      // Missing field: schema rejection, as a recoverable VALIDATION_ERROR.
      expect((await a.fail('place_order', {})).code).toBe('VALIDATION_ERROR');
      expect((await a.fail('place_order', { confirmation_id: '' })).code).toBe('CONFIRMATION_REQUIRED');
      expect((await a.fail('place_order', { confirmation_id: 'cnf_0123456789abcdef0123456789abcdef' })).code).toBe('CONFIRMATION_INVALID');
      expect((await a.fail('place_order', { confirmation_id: 'not-even-an-id' })).code).toBe('CONFIRMATION_INVALID');
      // B holds nothing but tries A's id: same answer as an unknown id, and A's id stays usable.
      await previewOf(b, { query: 'noodles' });
      expect((await b.fail('place_order', { confirmation_id: preview.confirmation_id })).code).toBe('CONFIRMATION_INVALID');
      expect(await confirmationUsed(s, userA, preview.confirmation_id)).toBe(false);
      expect(await totalOrders(s)).toBe(before);

      // A places once; the reuse is refused with the order id.
      const placed = await a.ok('place_order', { confirmation_id: preview.confirmation_id });
      const reused = await a.fail('place_order', { confirmation_id: preview.confirmation_id });
      expect(reused.code).toBe('CONFIRMATION_USED');
      expect(reused.details.order_id).toBe(placed.order.id);
      expect(await orderCount(s, userA)).toBe(1);

      // Expired: B previews, the clock moves past the TTL, place refuses.
      const late = await b.ok('preview_order');
      s.clock.advanceMinutes(CONFIRMATION_TTL_MIN + 1);
      expect((await b.fail('place_order', { confirmation_id: late.confirmation_id })).code).toBe('CONFIRMATION_EXPIRED');
      expect(await orderCount(s, userB)).toBe(0);
      expect(await totalOrders(s)).toBe(before + 1);
    } finally {
      await Promise.all([a.close(), b.close()]);
    }
  });
});

describe('a preview goes stale when the cart or the address changes', () => {
  it('cart changed after preview: CONFIRMATION_STALE, no order; a fresh preview places', async () => {
    const token = await evalTokenHttp(s, { diet: 'nonveg', city: 'Delhi' });
    const userId = await userIdOf(s, token);
    const m = await mcpClient(s, token);
    try {
      const { dish, preview } = await previewOf(m, { query: 'noodles' });
      await m.ok('update_cart', { dish_id: dish.id, quantity: 3 });
      expect((await m.fail('place_order', { confirmation_id: preview.confirmation_id })).code).toBe('CONFIRMATION_STALE');
      // A second preview, then an add_to_cart (quantity 1 -> 2) after it: stale again.
      await m.ok('update_cart', { dish_id: dish.id, quantity: 1 });
      const second = await m.ok('preview_order');
      await m.ok('add_to_cart', { dish_id: dish.id });
      expect((await m.fail('place_order', { confirmation_id: second.confirmation_id })).code).toBe('CONFIRMATION_STALE');
      expect(await orderCount(s, userId)).toBe(0);
      const fresh = await m.ok('preview_order');
      await m.ok('place_order', { confirmation_id: fresh.confirmation_id });
      expect(await orderCount(s, userId)).toBe(1);
    } finally {
      await m.close();
    }
  });

  it('address changed after preview (REST profile update): CONFIRMATION_STALE, no order', async () => {
    const user = await signupHttp(s, { diet: 'veg', city: 'Chennai', address_text: '1 Anna Salai, Chennai' });
    const m = await mcpClient(s, await mcpTokenHttp(s, user));
    try {
      const { preview } = await previewOf(m, { query: 'dosa' });
      await updateProfileHttp(s, user, { address_text: '221B Baker Street' });
      expect((await m.fail('place_order', { confirmation_id: preview.confirmation_id })).code).toBe('CONFIRMATION_STALE');
      expect(await orderCount(s, user.userId)).toBe(0);
      expect(await confirmationUsed(s, user.userId, preview.confirmation_id)).toBe(false);
    } finally {
      await m.close();
    }
  });
});

describe('profile rules are re-checked at place', () => {
  it('the profile gains an allergen after preview: place refuses, no order', async () => {
    const user = await signupHttp(s, { diet: 'nonveg', city: 'Hyderabad' });
    const m = await mcpClient(s, await mcpTokenHttp(s, user));
    try {
      const search = await m.ok('search_restaurants', { query: 'biryani' });
      const dish = search.restaurants.flatMap((r) => r.matching_dishes).find((d) => d.allergens.length > 0);
      expect(dish).toBeDefined();
      await m.ok('add_to_cart', { dish_id: dish!.id });
      const preview = await m.ok('preview_order');
      await updateProfileHttp(s, user, { allergens: [dish!.allergens[0]!] });
      const refused = await m.fail('place_order', { confirmation_id: preview.confirmation_id });
      expect(refused.code).toBe('ALLERGEN_CONFLICT');
      expect(await orderCount(s, user.userId)).toBe(0);
      expect(await confirmationUsed(s, user.userId, preview.confirmation_id)).toBe(false);
      // A new preview refuses too.
      expect((await m.fail('preview_order')).code).toBe('ALLERGEN_CONFLICT');
    } finally {
      await m.close();
    }
  });
});

describe(`a total above ${HIGH_VALUE_LIMIT} needs two separate place calls`, () => {
  it.each([false, true])('first call (confirm_high_value: %s) only challenges; the second call with the flag places', async (flagFirst) => {
    const token = await evalTokenHttp(s, { diet: 'veg', city: 'Bengaluru' });
    const userId = await userIdOf(s, token);
    const m = await mcpClient(s, token);
    try {
      const { dish } = await findDish(m, { query: 'paneer' });
      const qty = Math.floor(HIGH_VALUE_LIMIT / dish.price) + 1;
      expect(qty).toBeLessThanOrEqual(50);
      await m.ok('add_to_cart', { dish_id: dish.id, quantity: qty });
      const preview = await m.ok('preview_order');
      expect(preview.total).toBeGreaterThan(HIGH_VALUE_LIMIT);
      expect(preview.high_value).toBe(true);

      const first = await m.fail('place_order', { confirmation_id: preview.confirmation_id, confirm_high_value: flagFirst });
      expect(first.code).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');
      expect(await orderCount(s, userId)).toBe(0);
      // Without the flag the second call is refused again.
      expect((await m.fail('place_order', { confirmation_id: preview.confirmation_id })).code).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');
      expect(await orderCount(s, userId)).toBe(0);

      const placed = await m.ok('place_order', { confirmation_id: preview.confirmation_id, confirm_high_value: true });
      expect(placed.order.total).toBe(preview.total);
      expect(await orderCount(s, userId)).toBe(1);
    } finally {
      await m.close();
    }
  });
});
