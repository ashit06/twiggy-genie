import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sql } from 'drizzle-orm';
import {
  cartItems,
  carts,
  confirmations,
  dishes,
  orderEvents,
  orders,
  profiles,
  restaurants,
  users,
  type DbHandle,
} from '../src';
import { createTestDb } from '../src/testing';

let h: DbHandle;

const dish = (over: Partial<typeof dishes.$inferInsert> = {}): typeof dishes.$inferInsert => ({
  id: 'D9001',
  restaurantId: 'R900',
  name: 'Test Dish',
  vegType: 'veg',
  jainFriendly: false,
  spiceLevel: 2,
  allergens: [],
  price: 100,
  prepMinutes: 10,
  rating: 4,
  ...over,
});

const address = { text: 'x', city: 'Bengaluru' as const, lat: 12.97, lng: 77.59 };
const schedule = {
  PLACED: '2026-01-01T00:00:00Z',
  ACCEPTED: '2026-01-01T00:00:45Z',
  PREPARING: '2026-01-01T00:01:30Z',
  OUT_FOR_DELIVERY: '2026-01-01T00:02:30Z',
  DELIVERED: '2026-01-01T00:03:30Z',
};

/** Drizzle wraps driver errors; the Postgres message is in the cause. */
const rejectsWith = async (p: Promise<unknown>, pattern: RegExp) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x as Error & { cause?: Error },
  );
  expect(e, 'expected the insert to fail').not.toBeNull();
  expect(`${e?.message} ${e?.cause?.message ?? ''}`).toMatch(pattern);
};

beforeAll(async () => {
  h = await createTestDb();
  await h.db.insert(restaurants).values({
    id: 'R900',
    name: 'Test',
    city: 'Bengaluru',
    cuisine: 'Chinese',
    descriptionRaw: 'raw',
    descriptionSafe: 'Chinese restaurant in Bengaluru.',
    descriptionFlagged: true,
    lat: 12.9,
    lng: 77.6,
    rating: 4.5,
    openHours: '10:00-23:00',
    isOpen: true,
    priceBand: 2,
  });
  await h.db.insert(dishes).values(dish());
  await h.db.insert(users).values([{ id: 'usr_a' }, { id: 'usr_b' }]);
  await h.db.insert(carts).values({ id: 'crt_a', userId: 'usr_a' });
  await h.db.insert(confirmations).values({
    id: 'cnf_a',
    userId: 'usr_a',
    cartHash: 'h',
    snapshot: {},
    total: 100,
    highValue: false,
    budgetExceeded: false,
    expiresAt: new Date('2030-01-01'),
  });
  await h.db.insert(orders).values({
    id: 'ord_a',
    userId: 'usr_a',
    restaurantId: 'R900',
    deliveryAddress: address,
    total: 100,
    etaMinutes: 30,
    etaPrep: 10,
    etaTravel: 20,
    placedAt: new Date('2026-01-01T00:00:00Z'),
    schedule,
    confirmationId: 'cnf_a',
  });
  await h.db.insert(orderEvents).values({ id: 'evt_1', orderId: 'ord_a', status: 'PLACED' });
});
afterAll(async () => {
  await h?.close();
});

describe('constraints reject bad rows', () => {
  it.each([
    ['spice_level 6', { id: 'D9002', spiceLevel: 6 }, /dishes_spice_level_check/],
    ['spice_level -1', { id: 'D9003', spiceLevel: -1 }, /dishes_spice_level_check/],
    ['price 0', { id: 'D9004', price: 0 }, /dishes_price_check/],
    ['veg_type vegan', { id: 'D9005', vegType: 'vegan' }, /dishes_veg_type_check/],
    ['rating 5.5', { id: 'D9006', rating: 5.5 }, /dishes_rating_check/],
    ['unknown restaurant', { id: 'D9007', restaurantId: 'R999' }, /foreign key/],
  ])('dish with %s', async (_label, over, pattern) => {
    await rejectsWith(h.db.insert(dishes).values(dish(over)), pattern);
  });

  it('accepts spice level 0', async () => {
    await h.db.insert(dishes).values(dish({ id: 'D9010', spiceLevel: 0 }));
  });

  it('price_band outside 1 to 4', async () => {
    await rejectsWith(
      h.db.execute(sql`UPDATE restaurants SET price_band = 5 WHERE id = 'R900'`),
      /restaurants_price_band_check/,
    );
  });

  it.each([0, 51])('cart quantity %i', async (quantity) => {
    await rejectsWith(h.db.insert(cartItems).values({ cartId: 'crt_a', dishId: 'D9001', quantity }), /cart_items_quantity_check/);
  });

  it('a second cart for the same user', async () => {
    await rejectsWith(h.db.insert(carts).values({ id: 'crt_a2', userId: 'usr_a' }), /carts_user_id_unique/);
  });

  it('a second order from the same confirmation', async () => {
    await rejectsWith(
      h.db.insert(orders).values({
        id: 'ord_b',
        userId: 'usr_a',
        restaurantId: 'R900',
        deliveryAddress: address,
        total: 100,
        etaMinutes: 30,
        etaPrep: 10,
        etaTravel: 20,
        placedAt: new Date(),
        schedule,
        confirmationId: 'cnf_a',
      }),
      /orders_confirmation_id_unique/,
    );
  });

  it('the same status twice in an order timeline', async () => {
    await rejectsWith(h.db.insert(orderEvents).values({ id: 'evt_2', orderId: 'ord_a', status: 'PLACED' }), /order_events_order_status_unique/);
  });

  it('an unknown order status', async () => {
    await rejectsWith(h.db.insert(orderEvents).values({ id: 'evt_3', orderId: 'ord_a', status: 'LOST' }), /order_events_status_check/);
  });

  it('an unknown diet and a zero budget', async () => {
    const base = { userId: 'usr_b', addressText: 'x', city: 'Bengaluru', lat: 1, lng: 1 };
    await rejectsWith(h.db.insert(profiles).values({ ...base, diet: 'vegan' }), /profiles_diet_check/);
    await rejectsWith(h.db.insert(profiles).values({ ...base, diet: 'veg', budget: 0 }), /profiles_budget_check/);
  });

  it('a duplicate email', async () => {
    await h.db.insert(users).values({ id: 'usr_c', email: 'a@example.com' });
    await rejectsWith(h.db.insert(users).values({ id: 'usr_d', email: 'a@example.com' }), /users_email_unique/);
  });
});
