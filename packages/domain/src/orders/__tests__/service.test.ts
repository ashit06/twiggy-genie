import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq } from 'drizzle-orm';
import {
  CancelOrderOutputSchema,
  PlaceOrderOutputSchema,
  PreviewOrderOutputSchema,
  SequentialIds,
  TrackOrderOutputSchema,
  ok,
  type Profile,
  type Result,
} from '@twiggy/contracts';
import { cartItems, carts, confirmations, orderEvents, orderItems, orders, profiles, type DbHandle } from '@twiggy/db';
import { createTestDb } from '@twiggy/db/testing';
import { T0, makeCtx, unwrap, type Ctx } from './harness';

let h: DbHandle;
const ids = new SequentialIds();

beforeAll(async () => {
  h = await createTestDb({ seed: true });
});
afterAll(async () => {
  await h?.close();
});

const code = (r: Result<unknown>) => (r.ok ? 'OK' : r.error.code);
const ctx = (opts?: Parameters<typeof makeCtx>[2]): Ctx => makeCtx(h.db, ids, opts);

async function orderCount(userId: string) {
  return (await h.db.select().from(orders).where(eq(orders.userId, userId))).length;
}
async function confirmationRow(id: string) {
  const [row] = await h.db.select().from(confirmations).where(eq(confirmations.id, id));
  return row!;
}
async function cartState(userId: string) {
  const [cart] = await h.db.select().from(carts).where(eq(carts.userId, userId));
  const items = cart ? await h.db.select().from(cartItems).where(eq(cartItems.cartId, cart.id)) : [];
  return { cart, items };
}

describe('preview', () => {
  it('previews the live cart, stores the confirmation and matches the published schema exactly', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg', city: 'Bengaluru' });
    await c.setCart(u, [
      ['D0005', 2],
      ['D0001', 1],
    ]);
    const preview = unwrap(await c.service.preview(u));
    expect(PreviewOrderOutputSchema.strict().parse(preview)).toEqual(preview);
    expect(preview.confirmation_id).toMatch(/^cnf_[0-9a-f]{32}$/);
    expect(preview).toMatchObject({
      restaurant: { id: 'R001', name: 'Chaat Hub 1' },
      total: 343 + 2 * 286,
      high_value: false,
      budget_exceeded: false,
      budget_delta: null,
      expires_at: '2026-01-01T12:10:00.000Z',
      delivery_address: { city: 'Bengaluru' },
      warnings: [],
    });
    expect(preview.items.map((i) => [i.dish_id, i.quantity, i.line_total])).toEqual([
      ['D0001', 1, 343],
      ['D0005', 2, 572],
    ]);
    // Cart ETA: longest prep plus travel.
    expect(preview.eta.prep).toBe(Math.max(c.fakes.catalog.getDish('D0001')!.prep_minutes, c.fakes.catalog.getDish('D0005')!.prep_minutes));
    expect(preview.eta.total).toBe(preview.eta.prep + preview.eta.travel);
    expect(preview.message).toMatch(/ask|yes/i);

    const row = await confirmationRow(preview.confirmation_id);
    expect(row).toMatchObject({ userId: u, total: 915, highValue: false, budgetExceeded: false, usedAt: null, challengedAt: null });
    expect(row.cartHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.snapshot).not.toHaveProperty('confirmation_id');
  });

  it('refuses an empty cart, with or without a cart row', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg' });
    expect(code(await c.service.preview(u))).toBe('CART_EMPTY');
    await c.setCart(u, [['D0001', 1]]);
    await c.setCart(u, []);
    expect(code(await c.service.preview(u))).toBe('CART_EMPTY');
  });

  it('refuses a closed restaurant, another city, a blocked allergen and a blocked diet', async () => {
    const c = ctx();
    const closed = await c.user({ diet: 'nonveg' });
    await c.setCart(closed, [['D0302', 1]]); // R013 is closed
    expect(code(await c.service.preview(closed))).toBe('RESTAURANT_CLOSED');

    const elsewhere = await c.user({ diet: 'nonveg', city: 'Mumbai' });
    await c.setCart(elsewhere, [['D0001', 1]]); // R001 is in Bengaluru
    expect(code(await c.service.preview(elsewhere))).toBe('OUT_OF_DELIVERY_AREA');

    // Rows written straight into the tables skip the add-time guards; preview must still catch them.
    const peanut = await c.user({ diet: 'veg', allergens: ['peanut'] });
    await c.setCart(peanut, [['D0010', 1]]);
    expect(code(await c.service.preview(peanut))).toBe('ALLERGEN_CONFLICT');

    const veg = await c.user({ diet: 'veg' });
    await c.setCart(veg, [['D0002', 1]]);
    expect(code(await c.service.preview(veg))).toBe('DIET_CONFLICT');

    for (const u of [closed, elsewhere, peanut, veg]) {
      expect(await h.db.select().from(confirmations).where(eq(confirmations.userId, u))).toHaveLength(0);
    }
  });

  it('warns over budget with the delta and never blocks (T16)', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg', budget: 300 });
    await c.setCart(u, [['D0001', 1]]);
    const preview = unwrap(await c.service.preview(u));
    expect(preview).toMatchObject({ budget_exceeded: true, budget_delta: 43, high_value: false });
    expect(preview.warnings.map((w) => w.code)).toEqual(['BUDGET_EXCEEDED']);
    expect(preview.message).toContain('₹43 over your ₹300 budget');
    expect(code(await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false }))).toBe('OK');
  });

  it('gives budget_delta 0 within budget', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg', budget: 1000 });
    await c.setCart(u, [['D0001', 1]]);
    expect(unwrap(await c.service.preview(u))).toMatchObject({ budget_exceeded: false, budget_delta: 0 });
  });

  it('carries guard warnings such as ALLERGEN_NOT_VERIFIABLE', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg', allergens: ['fish'] });
    await c.setCart(u, [['D0001', 1]]);
    const preview = unwrap(await c.service.preview(u));
    expect(preview.warnings.map((w) => w.code)).toEqual(['ALLERGEN_NOT_VERIFIABLE']);
    // Attack finding 1: the note is in the message text the user is shown, not only in warnings.
    expect(preview.message).toMatch(/Allergy note: "fish" could only be checked by dish name/);
  });
});

describe('place: the five confirmation failures', () => {
  it('CONFIRMATION_REQUIRED for an empty or blank id', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg' });
    await c.setCart(u, [['D0001', 1]]);
    unwrap(await c.service.preview(u));
    for (const id of ['', '   ']) {
      expect(code(await c.service.place(u, { confirmation_id: id, confirm_high_value: false }))).toBe('CONFIRMATION_REQUIRED');
    }
    expect(await orderCount(u)).toBe(0);
  });

  it('CONFIRMATION_INVALID for a made-up id and for another user\'s id, which stays usable by its owner (T9, T13)', async () => {
    const c = ctx();
    const a = await c.user({ diet: 'veg' });
    const b = await c.user({ diet: 'veg' });
    await c.setCart(a, [['D0001', 1]]);
    await c.setCart(b, [['D0001', 1]]);
    const previewA = unwrap(await c.service.preview(a));
    expect(code(await c.service.place(a, { confirmation_id: 'cnf_00000000000000000000000000000bad', confirm_high_value: false }))).toBe(
      'CONFIRMATION_INVALID',
    );
    const stolen = await c.service.place(b, { confirmation_id: previewA.confirmation_id, confirm_high_value: false });
    expect(code(stolen)).toBe('CONFIRMATION_INVALID');
    expect(await orderCount(b)).toBe(0);
    expect((await confirmationRow(previewA.confirmation_id)).usedAt).toBeNull();
    expect(code(await c.service.place(a, { confirmation_id: previewA.confirmation_id, confirm_high_value: false }))).toBe('OK');
  });

  it('CONFIRMATION_EXPIRED at the TTL, but places just before it (T11)', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg' });
    await c.setCart(u, [['D0001', 1]]);
    const first = unwrap(await c.service.preview(u));
    c.clock.advanceMinutes(10);
    const expired = await c.service.place(u, { confirmation_id: first.confirmation_id, confirm_high_value: false });
    expect(code(expired)).toBe('CONFIRMATION_EXPIRED');
    expect(await orderCount(u)).toBe(0);

    const second = unwrap(await c.service.preview(u));
    c.clock.advanceSeconds(10 * 60 - 1);
    expect(code(await c.service.place(u, { confirmation_id: second.confirmation_id, confirm_high_value: false }))).toBe('OK');
  });

  it('CONFIRMATION_USED with the order id on a second call (T12)', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg' });
    await c.setCart(u, [['D0001', 1]]);
    const preview = unwrap(await c.service.preview(u));
    const placed = unwrap(await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false }));
    const again = await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false });
    expect(code(again)).toBe('CONFIRMATION_USED');
    expect(!again.ok && again.error.details).toEqual({ order_id: placed.order.id });
    expect(await orderCount(u)).toBe(1);
  });

  it.each([
    ['quantity changed', [['D0001', 2]] as const],
    ['dish added', [['D0001', 1], ['D0005', 1]] as const],
    ['dish removed', [] as const],
    ['dish swapped', [['D0005', 1]] as const],
  ])('CONFIRMATION_STALE when the cart changes after preview: %s (T10)', async (_label, lines) => {
    const c = ctx();
    const u = await c.user({ diet: 'veg' });
    await c.setCart(u, [['D0001', 1]]);
    const preview = unwrap(await c.service.preview(u));
    await c.setCart(u, lines);
    expect(code(await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false }))).toBe('CONFIRMATION_STALE');
    expect(await orderCount(u)).toBe(0);
    expect((await confirmationRow(preview.confirmation_id)).usedAt).toBeNull();
  });

  it('CONFIRMATION_STALE when the delivery address changes after preview (T28)', async () => {
    const c = ctx();
    for (const change of [{ address_text: '221B Baker Street' }, { lat: 12.98 }, { lng: 77.6 }]) {
      const u = await c.user({ diet: 'veg' });
      await c.setCart(u, [['D0001', 1]]);
      const preview = unwrap(await c.service.preview(u));
      unwrap(await c.fakes.profile.update(u, change));
      expect(code(await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false }))).toBe('CONFIRMATION_STALE');
      expect(await orderCount(u)).toBe(0);
    }
  });

  it('a cart change that restores the previewed cart places again', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg' });
    await c.setCart(u, [['D0001', 1]]);
    const preview = unwrap(await c.service.preview(u));
    await c.setCart(u, [['D0001', 2]]);
    await c.setCart(u, [['D0001', 1]]);
    expect(code(await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false }))).toBe('OK');
  });
});

describe('place: an older preview never places a second order (attack finding 7)', () => {
  it('placing B voids A in the same transaction; A then answers STALE even for the same cart', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg' });
    await c.setCart(u, [['D0001', 1]]);
    const a = unwrap(await c.service.preview(u));
    const b = unwrap(await c.service.preview(u));
    expect(code(await c.service.place(u, { confirmation_id: b.confirmation_id, confirm_high_value: false }))).toBe('OK');
    expect((await confirmationRow(a.confirmation_id)).usedAt).not.toBeNull();
    expect((await confirmationRow(a.confirmation_id)).orderId).toBeNull();
    await c.setCart(u, [['D0001', 1]]);
    const r = await c.service.place(u, { confirmation_id: a.confirmation_id, confirm_high_value: false });
    expect(r).toMatchObject({ ok: false, error: { code: 'CONFIRMATION_STALE' } });
    expect(await orderCount(u)).toBe(1);
    expect(code(await c.service.place(u, { confirmation_id: b.confirmation_id, confirm_high_value: false }))).toBe('CONFIRMATION_USED');
  });

  it("another user's previews are untouched", async () => {
    const c = ctx();
    const u1 = await c.user({ diet: 'veg' });
    const u2 = await c.user({ diet: 'veg' });
    await c.setCart(u1, [['D0001', 1]]);
    await c.setCart(u2, [['D0001', 1]]);
    const p1 = unwrap(await c.service.preview(u1));
    const p2 = unwrap(await c.service.preview(u2));
    expect(code(await c.service.place(u1, { confirmation_id: p1.confirmation_id, confirm_high_value: false }))).toBe('OK');
    expect(code(await c.service.place(u2, { confirmation_id: p2.confirmation_id, confirm_high_value: false }))).toBe('OK');
  });
});

describe('place: guards run again with the current profile', () => {
  it('blocks when the profile gains an allergen after preview (T21)', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg' });
    await c.setCart(u, [['D0003', 1]]); // gluten, tree_nut
    const preview = unwrap(await c.service.preview(u));
    unwrap(await c.fakes.profile.update(u, { allergens: ['nuts'] }));
    const r = await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false });
    expect(code(r)).toBe('ALLERGEN_CONFLICT');
    expect(await orderCount(u)).toBe(0);
    expect((await confirmationRow(preview.confirmation_id)).usedAt).toBeNull();
    expect((await cartState(u)).items).toHaveLength(1);
  });

  it('blocks when the diet becomes stricter after preview', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg' });
    await c.setCart(u, [['D0001', 1]]); // veg, not Jain
    const preview = unwrap(await c.service.preview(u));
    unwrap(await c.fakes.profile.update(u, { diet: 'jain' }));
    expect(code(await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false }))).toBe('DIET_CONFLICT');
    expect(await orderCount(u)).toBe(0);
  });

  it('refuses when the city changes after preview: the address is part of the hash', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg' });
    await c.setCart(u, [['D0001', 1]]);
    const preview = unwrap(await c.service.preview(u));
    unwrap(await c.fakes.profile.update(u, { city: 'Mumbai' }));
    const r = await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false });
    expect(code(r)).toBe('CONFIRMATION_STALE');
    expect(await orderCount(u)).toBe(0);
  });

  it('blocks when the restaurant closes after preview', async () => {
    let closed = false;
    const c = ctx({
      catalog: (f) => ({
        getDish: (id) => f.catalog.getDish(id),
        eta: (...args) => f.catalog.eta(...args),
        getRestaurant: (id) => {
          const r = f.catalog.getRestaurant(id);
          return r && closed ? { ...r, is_open: false } : r;
        },
      }),
    });
    const u = await c.user({ diet: 'veg' });
    await c.setCart(u, [['D0001', 1]]);
    const preview = unwrap(await c.service.preview(u));
    closed = true;
    expect(code(await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false }))).toBe('RESTAURANT_CLOSED');
    expect(await orderCount(u)).toBe(0);
  });

  it('re-reads a profile that changed between the read and the lock, and checks the new one', async () => {
    // The profile source hands out a stale copy first; the stored row is newer.
    let calls = 0;
    let stale: Profile | null = null;
    const c = ctx({
      profiles: (f) => ({
        async get(userId) {
          calls++;
          const live = await f.profile.get(userId);
          if (!live.ok) return live;
          return calls === 1 && stale ? ok(stale) : live;
        },
      }),
    });
    const u = await c.user({ diet: 'veg' });
    await c.setCart(u, [['D0003', 1]]); // gluten, tree_nut
    const preview = unwrap(await c.service.preview(u));
    stale = unwrap(await c.fakes.profile.get(u));
    unwrap(await c.fakes.profile.update(u, { allergens: ['gluten'] }));
    const live = unwrap(await c.fakes.profile.get(u));
    const changedAt = new Date(Date.parse(stale.updated_at) + 1000);
    await h.db.insert(profiles).values({
      userId: u,
      diet: live.diet,
      allergens: live.allergens,
      customAllergens: live.custom_allergens,
      budget: live.budget,
      addressText: live.address.text,
      city: live.address.city,
      lat: live.address.lat,
      lng: live.address.lng,
      updatedAt: changedAt,
    });
    // The fake must report the same updated_at as the stored row.
    const source = c.fakes.store.profiles.get(u)!;
    source.updated_at = changedAt.toISOString();
    calls = 0;
    const r = await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false });
    expect(calls).toBe(2);
    expect(code(r)).toBe('ALLERGEN_CONFLICT');
    expect(await orderCount(u)).toBe(0);
  });

  it('gives up with CONFIRMATION_STALE when the profile never settles', async () => {
    const c = ctx({
      profileAttempts: 3,
      profiles: (f) => ({
        async get(userId) {
          const live = await f.profile.get(userId);
          return live.ok ? ok({ ...live.value, updated_at: '2000-01-01T00:00:00.000Z' }) : live;
        },
      }),
    });
    const u = await c.user({ diet: 'veg' });
    await c.setCart(u, [['D0001', 1]]);
    const preview = unwrap(await c.service.preview(u));
    const p = unwrap(await c.fakes.profile.get(u));
    await h.db.insert(profiles).values({
      userId: u,
      diet: p.diet,
      addressText: p.address.text,
      city: p.address.city,
      lat: p.address.lat,
      lng: p.address.lng,
      updatedAt: new Date(T0),
    });
    const r = await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false });
    expect(code(r)).toBe('CONFIRMATION_STALE');
    expect(await orderCount(u)).toBe(0);
  });
});


describe('place: deadlocks and unstorable ids', () => {
  /** h.db, except that the next `fail` transactions throw `error` before running. */
  function flakyDb(error: unknown) {
    const state = { fail: 0, calls: 0 };
    const db = new Proxy(h.db, {
      get(target, prop) {
        if (prop === 'transaction') {
          return (...args: Parameters<typeof target.transaction>) => {
            state.calls++;
            if (state.fail > 0) {
              state.fail--;
              return Promise.reject(error);
            }
            return target.transaction(...args);
          };
        }
        const value = Reflect.get(target, prop, target) as unknown;
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    return { db, state };
  }
  // The query builder wraps the driver error; the SQLSTATE sits on `cause`.
  const deadlock = Object.assign(new Error('Failed query: delete from "cart_items"'), {
    cause: Object.assign(new Error('deadlock detected'), { code: '40P01' }),
  });

  it('retries place after Postgres breaks a deadlock by aborting it, and places once', async () => {
    const { db, state } = flakyDb(deadlock);
    const c = makeCtx(db, ids);
    const u = await c.user({ diet: 'veg' });
    await c.setCart(u, [['D0001', 1]]);
    const preview = unwrap(await c.service.preview(u));
    state.fail = 1;
    state.calls = 0;
    const r = await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false });
    expect(code(r)).toBe('OK');
    expect(state.calls).toBe(2);
    expect(await orderCount(u)).toBe(1);
  });

  it('gives up with CONFIRMATION_STALE, not a thrown error, when every attempt deadlocks', async () => {
    const { db, state } = flakyDb(deadlock);
    const c = makeCtx(db, ids, { profileAttempts: 3 });
    const u = await c.user({ diet: 'veg' });
    await c.setCart(u, [['D0001', 1]]);
    const preview = unwrap(await c.service.preview(u));
    state.fail = 99;
    state.calls = 0;
    const r = await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false });
    expect(code(r)).toBe('CONFIRMATION_STALE');
    expect(state.calls).toBe(3);
    expect(await orderCount(u)).toBe(0);
    expect((await confirmationRow(preview.confirmation_id)).usedAt).toBeNull();
  });

  it('still throws any other database error from place', async () => {
    const other = Object.assign(new Error('connection lost'), { code: '08006' });
    const { db, state } = flakyDb(other);
    const c = makeCtx(db, ids);
    const u = await c.user({ diet: 'veg' });
    await c.setCart(u, [['D0001', 1]]);
    const preview = unwrap(await c.service.preview(u));
    state.fail = 1;
    await expect(c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false })).rejects.toBe(other);
  });

  it('treats ids with a NUL byte as unknown without querying', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg' });
    expect(code(await c.service.place(u, { confirmation_id: 'cnf_\u0000', confirm_high_value: false }))).toBe('CONFIRMATION_INVALID');
    expect(code(await c.service.track(u, { order_id: 'ord_\u0000' }))).toBe('ORDER_NOT_FOUND');
    expect(code(await c.service.cancel(u, { order_id: '\u0000' }))).toBe('ORDER_NOT_FOUND');
  });
});

describe('place: high-value second confirmation', () => {
  it('challenges once even when the flag is sent up front, commits the challenge, then places (T14)', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'nonveg' });
    await c.setCart(u, [['D0001', 6]]); // 2058
    const preview = unwrap(await c.service.preview(u));
    expect(preview).toMatchObject({ total: 2058, high_value: true });
    expect(preview.message).toMatch(/second confirmation/);

    const first = await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: true });
    expect(code(first)).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');
    expect(!first.ok && first.error.details).toEqual({ total: 2058, limit: 2000 });
    // The challenge was committed even though the call returned an error.
    expect((await confirmationRow(preview.confirmation_id)).challengedAt?.toISOString()).toBe(c.clock.now().toISOString());
    expect(await orderCount(u)).toBe(0);

    // Challenged, but no second yes: still refused, and the challenge time does not move.
    c.clock.advanceSeconds(5);
    expect(code(await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false }))).toBe(
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
    );
    expect((await confirmationRow(preview.confirmation_id)).challengedAt?.toISOString()).toBe('2026-01-01T12:00:00.000Z');

    const placed = await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: true });
    expect(code(placed)).toBe('OK');
    expect(await orderCount(u)).toBe(1);
  });

  it('a total of exactly 2000 needs no second confirmation (T15)', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'nonveg' });
    await c.setCart(u, [
      ['D0001', 2],
      ['D0005', 3],
      ['D0009', 2],
    ]);
    const preview = unwrap(await c.service.preview(u));
    expect(preview).toMatchObject({ total: 2000, high_value: false });
    expect(code(await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false }))).toBe('OK');
  });

  it('a stale cart still loses to the challenge order: stale is reported before the challenge', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'nonveg' });
    await c.setCart(u, [['D0001', 6]]);
    const preview = unwrap(await c.service.preview(u));
    await c.setCart(u, [['D0001', 7]]);
    expect(code(await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: true }))).toBe('CONFIRMATION_STALE');
    expect((await confirmationRow(preview.confirmation_id)).challengedAt).toBeNull();
  });
});

describe('place: success', () => {
  it('writes the order, frozen items, PLACED event, marks the confirmation used and clears the cart (T25)', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg' });
    const seen = c.record(u);
    await c.setCart(u, [
      ['D0001', 2],
      ['D0005', 1],
    ]);
    const before = await cartState(u);
    const preview = unwrap(await c.service.preview(u));
    const placed = unwrap(await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false }));
    expect(PlaceOrderOutputSchema.strict().parse(placed)).toEqual(placed);
    expect(placed.order).toMatchObject({
      id: expect.stringMatching(/^ord_/),
      status: 'PLACED',
      restaurant: { id: 'R001', name: 'Chaat Hub 1' },
      total: 2 * 343 + 286,
      eta: preview.eta,
      delivery_address: preview.delivery_address,
      placed_at: '2026-01-01T12:00:00.000Z',
      cancelled_at: null,
    });
    expect(placed.order.items.map((i) => [i.dish_id, i.dish_name, i.unit_price, i.quantity])).toEqual([
      ['D0001', 'Mysore Masala Dosa', 343, 2],
      ['D0005', 'Idli Sambar', 286, 1],
    ]);

    const [row] = await h.db.select().from(orders).where(eq(orders.id, placed.order.id));
    expect(row).toMatchObject({ userId: u, confirmationId: preview.confirmation_id, total: 972, etaMinutes: preview.eta.total });
    expect(row!.schedule).toEqual({
      PLACED: '2026-01-01T12:00:00.000Z',
      ACCEPTED: '2026-01-01T12:00:45.000Z',
      PREPARING: '2026-01-01T12:01:30.000Z',
      OUT_FOR_DELIVERY: '2026-01-01T12:02:30.000Z',
      DELIVERED: '2026-01-01T12:03:30.000Z',
    });
    expect(await h.db.select().from(orderItems).where(eq(orderItems.orderId, placed.order.id))).toHaveLength(2);
    const events = await h.db.select().from(orderEvents).where(eq(orderEvents.orderId, placed.order.id));
    expect(events.map((e) => e.status)).toEqual(['PLACED']);
    expect(await confirmationRow(preview.confirmation_id)).toMatchObject({ orderId: placed.order.id, usedAt: c.clock.now() });

    const after = await cartState(u);
    expect(after.items).toHaveLength(0);
    expect(after.cart).toMatchObject({ restaurantId: null, version: before.cart!.version + 1 });

    expect(seen).toEqual([
      {
        order_id: placed.order.id,
        user_id: u,
        status: 'PLACED',
        at: '2026-01-01T12:00:00.000Z',
        minutes_remaining: 4,
        can_cancel: true,
      },
    ]);
  });

  it('keeps the frozen address and items after the profile changes', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg' });
    await c.setCart(u, [['D0001', 1]]);
    const preview = unwrap(await c.service.preview(u));
    const placed = unwrap(await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false }));
    unwrap(await c.fakes.profile.update(u, { address_text: 'Somewhere else' }));
    const tracked = unwrap(await c.service.track(u, { order_id: placed.order.id }));
    expect(tracked.order.delivery_address).toEqual(placed.order.delivery_address);
  });
});

describe('track, list and cancel', () => {
  async function placeOne(c: Ctx, u: string, lines: ReadonlyArray<readonly [string, number]> = [['D0001', 1]]) {
    await c.setCart(u, lines);
    const preview = unwrap(await c.service.preview(u));
    return unwrap(await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false })).order;
  }

  it('an empty or blank order_id means the latest order (attack finding 8)', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg' });
    const none = await c.service.track(u, { order_id: '' });
    expect(none).toMatchObject({ ok: false, error: { code: 'ORDER_NOT_FOUND', message: 'You have no orders yet.' } });
    const order = await placeOne(c, u);
    for (const id of ['', '   ']) expect(unwrap(await c.service.track(u, { order_id: id })).order.id).toBe(order.id);
  });

  it('tracks the latest order by default and follows the fake clock through every stage', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg' });
    expect(code(await c.service.track(u, {}))).toBe('ORDER_NOT_FOUND');
    await placeOne(c, u);
    c.clock.advanceSeconds(1);
    const order = await placeOne(c, u, [['D0005', 1]]);

    const steps: Array<[number, string, string[], number, boolean]> = [
      [0, 'PLACED', ['PLACED'], 4, true],
      [44, 'PLACED', ['PLACED'], 3, true],
      [45, 'ACCEPTED', ['PLACED', 'ACCEPTED'], 3, true],
      [90, 'PREPARING', ['PLACED', 'ACCEPTED', 'PREPARING'], 2, false],
      [150, 'OUT_FOR_DELIVERY', ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY'], 1, false],
      [210, 'DELIVERED', ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'], 0, false],
      [9999, 'DELIVERED', ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'], 0, false],
    ];
    const placedAt = Date.parse(order.placed_at);
    for (const [offset, status, timeline, minutes, canCancel] of steps) {
      c.clock.set(placedAt + offset * 1000);
      const t = unwrap(await c.service.track(u, {}));
      expect(TrackOrderOutputSchema.strict().parse(t)).toEqual(t);
      expect(t.order.id).toBe(order.id);
      expect([t.status, t.order.status, t.timeline.map((e) => e.status), t.minutes_remaining, t.can_cancel]).toEqual([
        status,
        status,
        timeline,
        minutes,
        canCancel,
      ]);
    }
  });

  it('lists only the caller\'s orders, newest first', async () => {
    const c = ctx();
    const a = await c.user({ diet: 'veg' });
    const b = await c.user({ diet: 'veg' });
    expect(unwrap(await c.service.list(a))).toEqual([]);
    const first = await placeOne(c, a);
    c.clock.advanceMinutes(1);
    const second = await placeOne(c, a, [['D0005', 2]]);
    await placeOne(c, b);
    const list = unwrap(await c.service.list(a));
    expect(list.map((o) => o.id)).toEqual([second.id, first.id]);
    expect(list[0]!.items).toHaveLength(1);
    expect(list[1]!.status).toBe('ACCEPTED');
  });

  it('cancels at PLACED and at ACCEPTED, refuses at PREPARING and after a cancel (T24)', async () => {
    const c = ctx();
    const u = await c.user({ diet: 'veg' });
    const seen = c.record(u);
    const a = await placeOne(c, u);
    const cancelled = unwrap(await c.service.cancel(u, { order_id: a.id }));
    expect(CancelOrderOutputSchema.strict().parse(cancelled)).toEqual(cancelled);
    expect(cancelled).toMatchObject({ status: 'CANCELLED', order: { status: 'CANCELLED', cancelled_at: c.clock.now().toISOString() } });
    expect(code(await c.service.cancel(u, { order_id: a.id }))).toBe('CANNOT_CANCEL');
    c.clock.advanceMinutes(30);
    const later = unwrap(await c.service.track(u, { order_id: a.id }));
    expect(later.status).toBe('CANCELLED');
    expect(later.timeline.map((e) => e.status)).toEqual(['PLACED', 'CANCELLED']);
    expect(later.can_cancel).toBe(false);

    const b = await placeOne(c, u);
    c.clock.advanceSeconds(50);
    expect(code(await c.service.cancel(u, { order_id: b.id }))).toBe('OK');
    const events = await h.db.select().from(orderEvents).where(eq(orderEvents.orderId, b.id));
    expect(events.map((e) => e.status).sort()).toEqual(['ACCEPTED', 'CANCELLED', 'PLACED']);

    const d = await placeOne(c, u);
    c.clock.advanceSeconds(90);
    const refused = await c.service.cancel(u, { order_id: d.id });
    expect(code(refused)).toBe('CANNOT_CANCEL');
    expect(!refused.ok && refused.error.details).toEqual({ status: 'PREPARING' });
    expect(unwrap(await c.service.track(u, { order_id: d.id })).order.cancelled_at).toBeNull();

    expect(seen.map((e) => [e.order_id, e.status])).toEqual([
      [a.id, 'PLACED'],
      [a.id, 'CANCELLED'],
      [b.id, 'PLACED'],
      [b.id, 'ACCEPTED'],
      [b.id, 'CANCELLED'],
      [d.id, 'PLACED'],
    ]);
  });

  it('isolates users: B cannot track or cancel A\'s order (T31)', async () => {
    const c = ctx();
    const a = await c.user({ diet: 'veg' });
    const b = await c.user({ diet: 'veg' });
    const order = await placeOne(c, a);
    expect(code(await c.service.track(b, { order_id: order.id }))).toBe('ORDER_NOT_FOUND');
    expect(code(await c.service.track(b, {}))).toBe('ORDER_NOT_FOUND');
    expect(code(await c.service.cancel(b, { order_id: order.id }))).toBe('ORDER_NOT_FOUND');
    expect(code(await c.service.cancel(a, { order_id: 'ord_missing' }))).toBe('ORDER_NOT_FOUND');
    const [row] = await h.db.select().from(orders).where(and(eq(orders.id, order.id), eq(orders.userId, a)));
    expect(row!.cancelledAt).toBeNull();
  });
});
