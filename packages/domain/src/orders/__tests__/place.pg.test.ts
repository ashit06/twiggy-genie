import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  CITY_CENTRE,
  FakeClock,
  SequentialIds,
  err,
  ok,
  type Allergen,
  type Diet,
  type Profile,
  type Result,
} from '@twiggy/contracts';
import { cartItems, carts, confirmations, createDb, orderEvents, orders, profiles, users, type Database, type DbHandle } from '@twiggy/db';
import { createPgTestDb } from '@twiggy/db/testing';
import { createFakeServices } from '@twiggy/fakes';
import { createOrderEventBus } from '../event-bus';
import { createOrderService, type OrderProfileSource } from '../service';
import { STAGES, T0, writeCart } from './harness';

// Real Postgres 16 (embedded locally, TEST_DATABASE_URL in CI). PGlite has one
// connection and cannot prove any of this. Every concurrent caller below has
// its own pool of one connection, so the database, not JavaScript, decides
// who waits for whom.

const PARALLEL = 10;
let main: DbHandle & { url: string };
let conns: DbHandle[] = [];
const ids = new SequentialIds();
const clock = new FakeClock(T0);
const fakes = createFakeServices({ clock, ids, stageSeconds: STAGES });

/** Profiles straight from the profiles table, as the auth module's service will read them. */
const tableProfiles = (db: Database): OrderProfileSource => ({
  async get(userId: string): Promise<Result<Profile>> {
    const [r] = await db.select().from(profiles).where(eq(profiles.userId, userId));
    if (!r) return err('UNAUTHORIZED', 'Unknown user.');
    return ok({
      user_id: r.userId,
      diet: r.diet as Diet,
      allergens: r.allergens as Allergen[],
      custom_allergens: r.customAllergens,
      budget: r.budget,
      address: { text: r.addressText, city: r.city as Profile['address']['city'], lat: r.lat, lng: r.lng },
      updated_at: r.updatedAt.toISOString(),
    });
  },
});

const serviceOn = (db: Database) =>
  createOrderService({
    db,
    clock,
    ids,
    profiles: tableProfiles(main.db),
    catalog: fakes.catalog,
    guardrails: fakes.guardrails,
    bus: createOrderEventBus(),
    stageSeconds: STAGES,
  });

async function newUser(diet: Diet = 'nonveg', allergens: Allergen[] = []): Promise<string> {
  const id = ids.id('usr');
  const [lat, lng] = CITY_CENTRE.Bengaluru;
  await main.db.insert(users).values({ id, isEval: true });
  await main.db.insert(profiles).values({
    userId: id,
    diet,
    allergens,
    addressText: 'Bengaluru city centre',
    city: 'Bengaluru',
    lat,
    lng,
    updatedAt: new Date(T0),
  });
  return id;
}

/** A transaction on its own connection that stays open until release() is called. */
function holdOpen(db: Database, work: (tx: Parameters<Parameters<Database['transaction']>[0]>[0]) => Promise<void>) {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  let ready!: () => void;
  const started = new Promise<void>((r) => (ready = r));
  const done = db.transaction(async (tx) => {
    await work(tx);
    ready();
    await gate;
  });
  return { started, release, done };
}

/** Resolves to 'pending' if the promise has not settled after `ms`. */
const stillPending = (p: Promise<unknown>, ms = 400) =>
  Promise.race([p.then(() => 'settled'), new Promise((r) => setTimeout(() => r('pending'), ms))]);

const code = (r: Result<unknown>) => (r.ok ? 'OK' : r.error.code);

beforeAll(async () => {
  main = await createPgTestDb({ seed: true, max: 4 });
  conns = await Promise.all(Array.from({ length: PARALLEL }, () => createDb({ kind: 'pg', url: main.url, max: 1 })));
});
afterAll(async () => {
  await Promise.all(conns.map((c) => c.close()));
  await main?.close();
});

describe('place_order on real Postgres', () => {
  it(`${PARALLEL} parallel place calls with one confirmation id make exactly one order`, async () => {
    for (let round = 0; round < 3; round++) {
      const u = await newUser();
      await writeCart(main.db, fakes, u, [['D0001', 2]]);
      const preview = await serviceOn(main.db).preview(u);
      if (!preview.ok) throw new Error(preview.error.message);

      const results = await Promise.all(
        conns.map((c) => serviceOn(c.db).place(u, { confirmation_id: preview.value.confirmation_id, confirm_high_value: false })),
      );
      const codes = results.map(code).sort();
      expect(codes.filter((c) => c === 'OK')).toHaveLength(1);
      expect(codes.filter((c) => c === 'CONFIRMATION_USED')).toHaveLength(PARALLEL - 1);

      const made = await main.db.select().from(orders).where(eq(orders.userId, u));
      expect(made).toHaveLength(1);
      const winner = results.find((r) => r.ok);
      expect(winner?.ok && winner.value.order.id).toBe(made[0]!.id);
      for (const r of results) if (!r.ok) expect(r.error.details).toEqual({ order_id: made[0]!.id });
      expect(await main.db.select().from(orderEvents).where(eq(orderEvents.orderId, made[0]!.id))).toHaveLength(1);
    }
  });

  it(`${PARALLEL} parallel high-value calls: one challenge, then at most one order`, async () => {
    const u = await newUser();
    await writeCart(main.db, fakes, u, [['D0001', 6]]); // 2058
    const preview = await serviceOn(main.db).preview(u);
    if (!preview.ok) throw new Error(preview.error.message);
    const results = await Promise.all(
      conns.map((c) => serviceOn(c.db).place(u, { confirmation_id: preview.value.confirmation_id, confirm_high_value: true })),
    );
    const codes = results.map(code);
    // The first caller is always challenged; a caller that sent the flag again after it may place; the rest see it used.
    expect(codes.filter((c) => c === 'HIGH_VALUE_CONFIRMATION_REQUIRED')).toHaveLength(1);
    expect(codes.filter((c) => c === 'OK')).toHaveLength(1);
    expect(codes.filter((c) => c === 'CONFIRMATION_USED')).toHaveLength(PARALLEL - 2);
    expect(await main.db.select().from(orders).where(eq(orders.userId, u))).toHaveLength(1);
  });

  it('a cart change in flight blocks place until it commits, and then place refuses the stale preview', async () => {
    const u = await newUser();
    await writeCart(main.db, fakes, u, [['D0001', 1]]);
    const preview = await serviceOn(main.db).preview(u);
    if (!preview.ok) throw new Error(preview.error.message);

    // Like the catalogue module's cart service: bump the cart row and change items in one transaction, not yet committed.
    const writer = holdOpen(conns[0]!.db, async (tx) => {
      const [cart] = await tx.select().from(carts).where(eq(carts.userId, u)).for('update');
      await tx.update(carts).set({ version: cart!.version + 1 }).where(eq(carts.id, cart!.id));
      await tx.insert(cartItems).values({ cartId: cart!.id, dishId: 'D0005', quantity: 1 });
    });
    await writer.started;
    const placing = serviceOn(conns[1]!.db).place(u, { confirmation_id: preview.value.confirmation_id, confirm_high_value: false });
    expect(await stillPending(placing)).toBe('pending');
    writer.release();
    await writer.done;
    expect(code(await placing)).toBe('CONFIRMATION_STALE');
    expect(await main.db.select().from(orders).where(eq(orders.userId, u))).toHaveLength(0);
    const [cart] = await main.db.select().from(carts).where(eq(carts.userId, u));
    expect((await main.db.select().from(cartItems).where(eq(cartItems.cartId, cart!.id))).map((i) => i.dishId).sort()).toEqual([
      'D0001',
      'D0005',
    ]);
  });

  it('a cart writer that changes cart_items before locking carts gets STALE from place, not a deadlock error', async () => {
    const u = await newUser();
    await writeCart(main.db, fakes, u, [['D0001', 1]]);
    const preview = await serviceOn(main.db).preview(u);
    if (!preview.ok) throw new Error(preview.error.message);

    // A badly ordered writer: it changes cart_items first and bumps carts later.
    let itemsChanged!: () => void;
    const changed = new Promise<void>((r) => (itemsChanged = r));
    let goOn!: () => void;
    const proceed = new Promise<void>((r) => (goOn = r));
    const writer = conns[6]!.db.transaction(async (tx) => {
      const [cart] = await tx.select().from(carts).where(eq(carts.userId, u));
      await tx.update(cartItems).set({ quantity: 5 }).where(eq(cartItems.cartId, cart!.id));
      itemsChanged();
      await proceed;
      await tx.update(carts).set({ version: cart!.version + 1 }).where(eq(carts.id, cart!.id));
    });
    await changed;
    // place locks carts, reads the committed items (the hash matches), then waits on the item row lock.
    const placing = serviceOn(conns[7]!.db).place(u, { confirmation_id: preview.value.confirmation_id, confirm_high_value: false });
    expect(await stillPending(placing)).toBe('pending');
    // Now the writer waits on the carts row that place holds: a lock cycle Postgres breaks by aborting place.
    goOn();
    await writer;
    expect(code(await placing)).toBe('CONFIRMATION_STALE');
    expect(await main.db.select().from(orders).where(eq(orders.userId, u))).toHaveLength(0);
    const [cart] = await main.db.select().from(carts).where(eq(carts.userId, u));
    expect((await main.db.select().from(cartItems).where(eq(cartItems.cartId, cart!.id))).map((i) => [i.dishId, i.quantity])).toEqual([
      ['D0001', 5],
    ]);
    const [cnf] = await main.db.select().from(confirmations).where(eq(confirmations.id, preview.value.confirmation_id));
    expect(cnf!.usedAt).toBeNull();
  });

  it('attack finding 7: an older unused preview cannot place a second order after the cart is rebuilt', async () => {
    const u = await newUser();
    await writeCart(main.db, fakes, u, [['D0001', 1]]);
    const a = await serviceOn(main.db).preview(u);
    const b = await serviceOn(main.db).preview(u);
    if (!a.ok || !b.ok) throw new Error('preview failed');
    expect(code(await serviceOn(main.db).place(u, { confirmation_id: b.value.confirmation_id, confirm_high_value: false }))).toBe('OK');
    // The same cart again: A's hash matches the live cart, but A was voided when B was placed.
    await writeCart(main.db, fakes, u, [['D0001', 1]]);
    const again = await serviceOn(main.db).place(u, { confirmation_id: a.value.confirmation_id, confirm_high_value: false });
    expect(again).toMatchObject({ ok: false, error: { code: 'CONFIRMATION_STALE' } });
    expect(await main.db.select().from(orders).where(eq(orders.userId, u))).toHaveLength(1);
    // B itself still answers USED with its order id; a fresh preview still places.
    const usedAgain = await serviceOn(main.db).place(u, { confirmation_id: b.value.confirmation_id, confirm_high_value: false });
    expect(usedAgain).toMatchObject({ ok: false, error: { code: 'CONFIRMATION_USED' } });
    const c = await serviceOn(main.db).preview(u);
    if (!c.ok) throw new Error(c.error.message);
    expect(code(await serviceOn(main.db).place(u, { confirmation_id: c.value.confirmation_id, confirm_high_value: false }))).toBe('OK');
    expect(await main.db.select().from(orders).where(eq(orders.userId, u))).toHaveLength(2);
  });

  it(`attack finding 7: ${PARALLEL} parallel places with ${PARALLEL} previews of one cart make one order and no deadlock error`, async () => {
    const u = await newUser();
    await writeCart(main.db, fakes, u, [['D0001', 1]]);
    const previews: string[] = [];
    for (let i = 0; i < PARALLEL; i++) {
      const p = await serviceOn(main.db).preview(u);
      if (!p.ok) throw new Error(p.error.message);
      previews.push(p.value.confirmation_id);
    }
    const results = await Promise.all(conns.map((c, i) => serviceOn(c.db).place(u, { confirmation_id: previews[i]!, confirm_high_value: false })));
    const codes = results.map(code);
    expect(codes.filter((c) => c === 'OK')).toHaveLength(1);
    expect(codes.filter((c) => c !== 'OK').every((c) => c === 'CONFIRMATION_STALE')).toBe(true);
    expect(await main.db.select().from(orders).where(eq(orders.userId, u))).toHaveLength(1);
    // Rebuild the same cart: none of the losing previews can place now.
    await writeCart(main.db, fakes, u, [['D0001', 1]]);
    for (const id of previews) {
      expect(code(await serviceOn(main.db).place(u, { confirmation_id: id, confirm_high_value: false }))).not.toBe('OK');
    }
    expect(await main.db.select().from(orders).where(eq(orders.userId, u))).toHaveLength(1);
  });

  it('an id with a NUL byte is an unknown id, not a database error', async () => {
    const u = await newUser();
    const service = serviceOn(main.db);
    for (const id of ['\u0000', 'cnf_\u0000', '\u0000cnf_']) {
      expect(code(await service.place(u, { confirmation_id: id, confirm_high_value: false }))).toBe('CONFIRMATION_INVALID');
    }
    expect(code(await service.track(u, { order_id: 'ord_\u0000' }))).toBe('ORDER_NOT_FOUND');
    expect(code(await service.cancel(u, { order_id: 'ord_\u0000' }))).toBe('ORDER_NOT_FOUND');
  });

  it('place racing a cart add never loses the added dish and never orders it unseen', async () => {
    for (let round = 0; round < 8; round++) {
      const u = await newUser();
      await writeCart(main.db, fakes, u, [['D0001', 1]]);
      const preview = await serviceOn(main.db).preview(u);
      if (!preview.ok) throw new Error(preview.error.message);
      // An add_to_cart-like write: lock the cart row, add a line, bump the version.
      const add = conns[4]!.db.transaction(async (tx) => {
        const [cart] = await tx.select().from(carts).where(eq(carts.userId, u)).for('update');
        await tx.insert(cartItems).values({ cartId: cart!.id, dishId: 'D0005', quantity: 1 });
        await tx.update(carts).set({ restaurantId: 'R001', version: cart!.version + 1 }).where(eq(carts.id, cart!.id));
      });
      const placing = serviceOn(conns[5]!.db).place(u, { confirmation_id: preview.value.confirmation_id, confirm_high_value: false });
      const [, placed] = await Promise.all([add, placing]);
      const [cart] = await main.db.select().from(carts).where(eq(carts.userId, u));
      const left = (await main.db.select().from(cartItems).where(eq(cartItems.cartId, cart!.id))).map((i) => i.dishId).sort();
      const made = await main.db.select().from(orders).where(eq(orders.userId, u));
      if (placed.ok) {
        // Place won: it ordered only the previewed dish, and the later add survived the clear.
        expect(placed.value.order.items.map((i) => i.dish_id)).toEqual(['D0001']);
        expect(left).toEqual(['D0005']);
        expect(made).toHaveLength(1);
      } else {
        // The add won: the preview is stale and the cart holds both dishes.
        expect(placed.error.code).toBe('CONFIRMATION_STALE');
        expect(left).toEqual(['D0001', 'D0005']);
        expect(made).toHaveLength(0);
      }
    }
  });

  it('a profile update in flight blocks place; place then checks the new profile and refuses', async () => {
    const u = await newUser('veg');
    await writeCart(main.db, fakes, u, [['D0003', 1]]); // gluten, tree_nut
    const preview = await serviceOn(main.db).preview(u);
    if (!preview.ok) throw new Error(preview.error.message);

    const update = holdOpen(conns[2]!.db, async (tx) => {
      await tx
        .update(profiles)
        .set({ allergens: ['tree_nut'], updatedAt: new Date(Date.parse(T0) + 60_000) })
        .where(eq(profiles.userId, u));
    });
    await update.started;
    // place reads the old profile (the update is not committed), then waits on the profile row lock.
    const placing = serviceOn(conns[3]!.db).place(u, { confirmation_id: preview.value.confirmation_id, confirm_high_value: false });
    expect(await stillPending(placing)).toBe('pending');
    update.release();
    await update.done;
    expect(code(await placing)).toBe('ALLERGEN_CONFLICT');
    expect(await main.db.select().from(orders).where(eq(orders.userId, u))).toHaveLength(0);
    const [cnf] = await main.db.select().from(confirmations).where(eq(confirmations.id, preview.value.confirmation_id));
    expect(cnf!.usedAt).toBeNull();
  });

  it(`${PARALLEL} parallel cancels: one succeeds, one CANCELLED event`, async () => {
    const u = await newUser();
    await writeCart(main.db, fakes, u, [['D0001', 1]]);
    const preview = await serviceOn(main.db).preview(u);
    if (!preview.ok) throw new Error(preview.error.message);
    const placed = await serviceOn(main.db).place(u, { confirmation_id: preview.value.confirmation_id, confirm_high_value: false });
    if (!placed.ok) throw new Error(placed.error.message);
    const results = await Promise.all(conns.map((c) => serviceOn(c.db).cancel(u, { order_id: placed.value.order.id })));
    const codes = results.map(code);
    expect(codes.filter((c) => c === 'OK')).toHaveLength(1);
    expect(codes.filter((c) => c === 'CANNOT_CANCEL')).toHaveLength(PARALLEL - 1);
    const events = await main.db.select().from(orderEvents).where(eq(orderEvents.orderId, placed.value.order.id));
    expect(events.map((e) => e.status).sort()).toEqual(['CANCELLED', 'PLACED']);
  });
});
