import { expect } from 'vitest';
import { ErrorBodySchema, OrderSchema, ViewCartOutputSchema } from '@twiggy/contracts';
import { z } from 'zod';
import { findDish, mcpClient, mcpTokenHttp, orderCount, signupHttp, type Mcp, type RealServer, type WebUser } from './real-harness';

// Two users ordering at the same time never see each other's cart, orders or
// confirmations. Shared by the PGlite and the real-Postgres test files.

const OrdersList = z.object({ orders: z.array(OrderSchema) });

async function flow(m: Mcp, query: string) {
  const { dish } = await findDish(m, { query });
  await m.ok('add_to_cart', { dish_id: dish.id, quantity: 2 });
  const cart = await m.ok('view_cart');
  const preview = await m.ok('preview_order');
  return { dish, cart, preview };
}

export async function runTwoUserIsolation(s: RealServer, rounds = 3) {
  const [ua, ub]: WebUser[] = await Promise.all([
    signupHttp(s, { diet: 'veg', city: 'Bengaluru', allergens: ['peanut'] }),
    signupHttp(s, { diet: 'nonveg', city: 'Bengaluru' }),
  ]);
  const [a, b] = await Promise.all([mcpTokenHttp(s, ua!).then((t) => mcpClient(s, t)), mcpTokenHttp(s, ub!).then((t) => mcpClient(s, t))]);
  try {
    for (let round = 0; round < rounds; round++) {
      // Real time moves between orders; with a frozen clock "latest order" would be a tie.
      s.clock.advanceSeconds(1);
      const [fa, fb] = await Promise.all([flow(a, 'dosa'), flow(b, 'chicken')]);
      // Each cart holds only its own user's dish.
      expect(fa.cart.cart.items.map((i) => i.dish_id)).toEqual([fa.dish.id]);
      expect(fb.cart.cart.items.map((i) => i.dish_id)).toEqual([fb.dish.id]);
      expect(fa.preview.items.map((i) => i.dish_id)).toEqual([fa.dish.id]);
      expect(fb.preview.items.map((i) => i.dish_id)).toEqual([fb.dish.id]);

      // Neither can place, read or spend the other's confirmation.
      const [crossA, crossB] = await Promise.all([
        a.fail('place_order', { confirmation_id: fb.preview.confirmation_id }),
        b.fail('place_order', { confirmation_id: fa.preview.confirmation_id }),
      ]);
      expect([crossA.code, crossB.code]).toEqual(['CONFIRMATION_INVALID', 'CONFIRMATION_INVALID']);

      const [pa, pb] = await Promise.all([
        a.ok('place_order', { confirmation_id: fa.preview.confirmation_id }),
        b.ok('place_order', { confirmation_id: fb.preview.confirmation_id }),
      ]);
      expect(pa.order.items.map((i) => i.dish_id)).toEqual([fa.dish.id]);
      expect(pb.order.items.map((i) => i.dish_id)).toEqual([fb.dish.id]);

      // Neither can track or cancel the other's order, over MCP or REST.
      const [ta, tb, ca, cb] = await Promise.all([
        a.fail('track_order', { order_id: pb.order.id }),
        b.fail('track_order', { order_id: pa.order.id }),
        a.fail('cancel_order', { order_id: pb.order.id }),
        b.fail('cancel_order', { order_id: pa.order.id }),
      ]);
      expect([ta.code, tb.code, ca.code, cb.code]).toEqual(['ORDER_NOT_FOUND', 'ORDER_NOT_FOUND', 'ORDER_NOT_FOUND', 'ORDER_NOT_FOUND']);
      expect((await a.ok('track_order', { order_id: pa.order.id })).status).toBe('PLACED');
      for (const [user, other] of [[ua!, pb.order.id], [ub!, pa.order.id]] as const) {
        for (const path of [`/api/orders/${other}`, `/api/orders/${other}/events`]) {
          const res = await fetch(`${s.base}${path}`, { headers: { cookie: user.cookie } });
          expect(res.status, path).toBe(404);
          expect(ErrorBodySchema.parse(await res.json()).error.code).toBe('ORDER_NOT_FOUND');
        }
      }
      // The latest order by default is each user's own.
      expect((await a.ok('track_order')).order.id).toBe(pa.order.id);
      expect((await b.ok('track_order')).order.id).toBe(pb.order.id);
    }

    // REST lists and carts show each user only their own data.
    const [la, lb] = await Promise.all(
      [ua!, ub!].map(async (u) => OrdersList.parse(await (await fetch(`${s.base}/api/orders`, { headers: { cookie: u.cookie } })).json())),
    );
    expect(la!.orders).toHaveLength(rounds);
    expect(lb!.orders).toHaveLength(rounds);
    expect(la!.orders.some((o) => lb!.orders.some((p) => p.id === o.id))).toBe(false);
    expect(await orderCount(s, ua!.userId)).toBe(rounds);
    expect(await orderCount(s, ub!.userId)).toBe(rounds);

    await a.ok('add_to_cart', { dish_id: (await findDish(a, { query: 'dosa' })).dish.id });
    const cartB = ViewCartOutputSchema.parse(await (await fetch(`${s.base}/api/cart`, { headers: { cookie: ub!.cookie } })).json());
    expect(cartB.cart.items).toEqual([]);
    const cartA = ViewCartOutputSchema.parse(await (await fetch(`${s.base}/api/cart`, { headers: { cookie: ua!.cookie } })).json());
    expect(cartA.cart.items).toHaveLength(1);
  } finally {
    await Promise.all([a.close(), b.close()]);
  }
}
