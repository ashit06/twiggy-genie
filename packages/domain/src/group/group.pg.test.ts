import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { FakeClock, randomIds, unwrap, type Result } from '@twiggy/contracts';
import { createDb, groupMembers, groupOrders, orders, profiles, type Database, type DbHandle } from '@twiggy/db';
import { createPgTestDb } from '@twiggy/db/testing';
import { DOSA, LEMON_RICE, T0, makeStack, type Stack } from './__tests__/stack';

// B4 races on real Postgres 16 (embedded locally, TEST_DATABASE_URL in CI).
// PGlite has one connection and cannot show any of this. The stack runs on a
// pool, so parallel calls really run at the same time; the deterministic
// tests hold a lock open on a separate connection to force one interleaving.

let main: DbHandle & { url: string };
let side: DbHandle;
let s: Stack;

beforeAll(async () => {
  main = await createPgTestDb({ seed: true, max: 24 });
  side = await createDb({ kind: 'pg', url: main.url, max: 2 });
  s = await makeStack(main.db, { ids: randomIds, clock: new FakeClock(T0) });
});
afterAll(async () => {
  await side?.close();
  await main?.close();
});

const code = (r: Result<unknown>) => (r.ok ? 'OK' : r.error.code);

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

const stillPending = (p: Promise<unknown>, ms = 400) =>
  Promise.race([p.then(() => 'settled'), new Promise((r) => setTimeout(() => r('pending'), ms))]);

async function ordersOf(userId: string) {
  return main.db.select().from(orders).where(eq(orders.userId, userId));
}

describe('join against place (real Postgres)', () => {
  it('never orders a dish unsafe for someone who joined: parallel join/place pairs', async () => {
    const outcomes: string[] = [];
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // Batches of 12 pairs, until both commit orders have been seen (at most 4 batches).
    for (let batch = 0; batch < 4 && new Set(outcomes).size < 2; batch++) {
      await Promise.all(
        Array.from({ length: 12 }, async (_, i) => {
          const { host, code: c } = await s.hostWithGroup('nonveg', [], [[LEMON_RICE, 1]]);
          const p = unwrap(await s.orders.preview(host));
          const guest = await s.user('veg', ['peanut']);
          // Even pairs start the join first; odd pairs start place first and the join 2 to 17 ms later.
          const k = Math.floor(i / 2);
          const [joined, placed] = await Promise.all([
            (i % 2 === 0 ? Promise.resolve() : delay(2 + 3 * k)).then(() => s.groups.join(guest, { code: c })),
            (i % 2 === 0 ? delay(k) : Promise.resolve()).then(() =>
              s.orders.place(host, { confirmation_id: p.confirmation_id, confirm_high_value: false }),
            ),
          ]);
          // Exactly one wins. Both succeeding would be an order with peanut for a member allergic to it.
          expect([code(joined), code(placed)].filter((x) => x === 'OK')).toHaveLength(1);
          if (placed.ok) {
            expect(code(joined)).toBe('NOT_FOUND');
            expect(await ordersOf(host)).toHaveLength(1);
          } else {
            expect(placed.error.code).toBe('CONFIRMATION_STALE');
            expect(await ordersOf(host)).toHaveLength(0);
            expect(code(await s.orders.preview(host))).toBe('ALLERGEN_CONFLICT');
            unwrap(await s.groups.close(host));
          }
          outcomes.push(placed.ok ? 'placed' : 'joined');
        }),
      );
    }
    // Both commit orders were exercised, so the test is not vacuous.
    expect(new Set(outcomes), JSON.stringify(outcomes)).toEqual(new Set(['placed', 'joined']));
  });

  it('a place that starts while a join holds the group waits for it, then refuses', async () => {
    const { host, code: c } = await s.hostWithGroup('nonveg', [], [[LEMON_RICE, 1]]);
    const p = unwrap(await s.orders.preview(host));
    const guest = await s.user('veg', ['peanut']);
    const [g] = await main.db.select().from(groupOrders).where(and(eq(groupOrders.hostUserId, host), eq(groupOrders.status, 'open')));
    // What join does, held open on another connection: lock the group, add the member, bump the version.
    const join = holdOpen(side.db, async (tx) => {
      await tx.select().from(groupOrders).where(eq(groupOrders.id, g!.id)).for('update');
      await tx.insert(groupMembers).values({ id: `gmb_race_${Date.now()}`, groupId: g!.id, userId: guest, role: 'guest', displayName: 'Racer', joinedAt: new Date(T0) });
      await tx.update(groupOrders).set({ version: sql`${groupOrders.version} + 1` }).where(eq(groupOrders.id, g!.id));
    });
    await join.started;
    const place = s.orders.place(host, { confirmation_id: p.confirmation_id, confirm_high_value: false });
    expect(await stillPending(place)).toBe('pending');
    join.release();
    await join.done;
    expect(code(await place)).toBe('CONFIRMATION_STALE');
    expect(await ordersOf(host)).toHaveLength(0);
    expect(code(await s.orders.preview(host))).toBe('ALLERGEN_CONFLICT');
    expect(c).toBeTruthy();
    unwrap(await s.groups.close(host));
  });

  it('a join that starts while place holds the group waits, then finds the group gone', async () => {
    const { host, code: c } = await s.hostWithGroup('nonveg', [], [[DOSA, 1]]);
    const p = unwrap(await s.orders.preview(host));
    const [g] = await main.db.select().from(groupOrders).where(and(eq(groupOrders.hostUserId, host), eq(groupOrders.status, 'open')));
    // Hold the group as place does (FOR UPDATE), then end it as the committed order would.
    const placeLike = holdOpen(side.db, async (tx) => {
      await tx.select().from(groupOrders).where(eq(groupOrders.id, g!.id)).for('update');
      await tx.update(groupOrders).set({ status: 'placed', closedAt: new Date(T0) }).where(eq(groupOrders.id, g!.id));
      await tx.update(groupMembers).set({ leftAt: new Date(T0), leftReason: 'placed' }).where(and(eq(groupMembers.groupId, g!.id), isNull(groupMembers.leftAt)));
    });
    await placeLike.started;
    const guest = await s.user('veg', ['peanut']);
    const join = s.groups.join(guest, { code: c });
    expect(await stillPending(join)).toBe('pending');
    placeLike.release();
    await placeLike.done;
    expect(code(await join)).toBe('NOT_FOUND');
    // The real place now sees no group, but the preview was made under one: stale, never a silent order.
    expect(code(await s.orders.place(host, { confirmation_id: p.confirmation_id, confirm_high_value: false }))).toBe('CONFIRMATION_STALE');
  });

  it('a guest allergy change committed while place waits makes place refuse', async () => {
    const { host, code: c } = await s.hostWithGroup('nonveg', [], [[LEMON_RICE, 1]]);
    const guest = await s.user('nonveg');
    unwrap(await s.groups.join(guest, { code: c }));
    const p = unwrap(await s.orders.preview(host));
    const edit = holdOpen(side.db, async (tx) => {
      await tx.select().from(profiles).where(eq(profiles.userId, guest)).for('update');
      await tx.update(profiles).set({ allergens: ['peanut'] }).where(eq(profiles.userId, guest));
    });
    await edit.started;
    const place = s.orders.place(host, { confirmation_id: p.confirmation_id, confirm_high_value: false });
    expect(await stillPending(place)).toBe('pending');
    edit.release();
    await edit.done;
    expect(code(await place)).toBe('CONFIRMATION_STALE');
    expect(await ordersOf(host)).toHaveLength(0);
    unwrap(await s.groups.close(host));
  });
});

describe('membership under concurrency (real Postgres)', () => {
  it('11 simultaneous joins all land, with unique names and one version bump each', async () => {
    const { host, code: c } = await s.hostWithGroup('nonveg');
    const guests = await Promise.all(Array.from({ length: 11 }, (_, i) => s.user('nonveg', [], `same.name${i}@example.test`)));
    const results = await Promise.all(guests.map((g) => s.groups.join(g, { code: c })));
    expect(results.map(code)).toEqual(Array(11).fill('OK'));
    const view = unwrap(await s.groups.view(host)).group!;
    expect(view.members).toHaveLength(12);
    expect(new Set(view.members.map((m) => m.display_name)).size).toBe(12);
    expect(view.version).toBe(12);
    // Full now.
    expect(code(await s.groups.join(await s.user('nonveg'), { code: c }))).toBe('VALIDATION_ERROR');
    unwrap(await s.groups.close(host));
  });

  it('one user joining two groups at once ends up in exactly one', async () => {
    for (let round = 0; round < 5; round++) {
      const a = await s.hostWithGroup('nonveg');
      const b = await s.hostWithGroup('nonveg');
      const guest = await s.user('nonveg');
      const results = await Promise.all([s.groups.join(guest, { code: a.code }), s.groups.join(guest, { code: b.code })]);
      expect(results.map(code).sort()).toEqual(['OK', 'VALIDATION_ERROR']);
      const live = await main.db.select().from(groupMembers).where(and(eq(groupMembers.userId, guest), isNull(groupMembers.leftAt)));
      expect(live).toHaveLength(1);
      unwrap(await s.groups.close(a.host));
      unwrap(await s.groups.close(b.host));
    }
  });

  it('10 guests adding at once lose no quantity and every share is attributed', async () => {
    const { host, code: c } = await s.hostWithGroup('nonveg');
    const guests = await Promise.all(Array.from({ length: 10 }, () => s.user('nonveg')));
    for (const g of guests) unwrap(await s.groups.join(g, { code: c }));
    const results = await Promise.all(guests.map((g) => s.groups.setShare(g, { dish_id: DOSA, quantity: 2 })));
    expect(results.map(code)).toEqual(Array(10).fill('OK'));
    const line = unwrap(await s.groups.view(host)).group!.cart.items.find((i) => i.dish_id === DOSA)!;
    expect(line.quantity).toBe(21);
    expect(line.added_by.reduce((n, a) => n + a.quantity, 0)).toBe(21);
    expect(line.added_by).toHaveLength(11);
    unwrap(await s.groups.close(host));
    expect(unwrap(await s.cart.get(host)).cart.items).toEqual([expect.objectContaining({ dish_id: DOSA, quantity: 1 })]);
  });

  it('leave racing place: the guest\'s dishes are either in the order with the guest still in, or out of both', async () => {
    const seen = new Set<string>();
    const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));
    // At least six rounds, then on (with a growing head start for one side)
    // until both outcomes were seen. Which side wins depends on the machine;
    // the safety checks below must hold in every round.
    for (let round = 0; round < 6 || (seen.size < 2 && round < 40); round++) {
      const { host, code: c } = await s.hostWithGroup('nonveg');
      const guest = await s.user('nonveg');
      unwrap(await s.groups.join(guest, { code: c }));
      unwrap(await s.groups.setShare(guest, { dish_id: DOSA, quantity: 2 }));
      const p = unwrap(await s.orders.preview(host));
      const lag = Math.floor(round / 2);
      const [left, placed] = await Promise.all([
        (round % 2 === 0 ? Promise.resolve() : delay(lag)).then(() => s.groups.leave(guest)),
        (round % 2 === 0 ? delay(lag) : Promise.resolve()).then(() =>
          s.orders.place(host, { confirmation_id: p.confirmation_id, confirm_high_value: false }),
        ),
      ]);
      seen.add(placed.ok ? 'placed' : 'left');
      expect([code(left), code(placed)].filter((x) => x === 'OK')).toHaveLength(1);
      if (placed.ok) expect(placed.value.order.items[0]!.quantity).toBe(3);
      else {
        expect(placed.error.code).toBe('CONFIRMATION_STALE');
        expect(unwrap(await s.cart.get(host)).cart.items[0]!.quantity).toBe(1);
        unwrap(await s.groups.close(host));
      }
    }
    expect(seen).toEqual(new Set(['placed', 'left']));
  });

  it('close racing guest adds leaves only the host\'s own dishes', async () => {
    for (let round = 0; round < 4; round++) {
      const { host, code: c } = await s.hostWithGroup('nonveg');
      const guests = await Promise.all(Array.from({ length: 4 }, () => s.user('nonveg')));
      for (const g of guests) unwrap(await s.groups.join(g, { code: c }));
      const results = await Promise.all([s.groups.close(host), ...guests.map((g) => s.groups.setShare(g, { dish_id: DOSA, quantity: 1 }))]);
      expect(code(results[0]!)).toBe('OK');
      for (const r of results.slice(1)) expect(['OK', 'NOT_FOUND']).toContain(code(r));
      expect(unwrap(await s.cart.get(host)).cart.items).toEqual([expect.objectContaining({ dish_id: DOSA, quantity: 1 })]);
    }
  });
});
