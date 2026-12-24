import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { FakeClock, SequentialIds } from '@twiggy/contracts';
import { orderEvents, type DbHandle } from '@twiggy/db';
import { createTestDb } from '@twiggy/db/testing';
import { createOrderEventBus } from '../event-bus';
import { createOrderTicker } from '../ticker';
import { makeCtx, unwrap, type Ctx } from './harness';

let h: DbHandle;
const ids = new SequentialIds();

beforeAll(async () => {
  h = await createTestDb({ seed: true });
});
afterAll(async () => {
  await h?.close();
});

async function placeOne(c: Ctx, u: string) {
  await c.setCart(u, [['D0001', 1]]);
  const preview = unwrap(await c.service.preview(u));
  return unwrap(await c.service.place(u, { confirmation_id: preview.confirmation_id, confirm_high_value: false })).order;
}
const statuses = async (orderId: string) =>
  (await h.db.select().from(orderEvents).where(eq(orderEvents.orderId, orderId))).map((e) => e.status).sort();

describe('order ticker', () => {
  it('publishes each new status once, fills skipped stages in order, then forgets delivered orders', async () => {
    const c = makeCtx(h.db, ids);
    const u = await c.user({ diet: 'veg' });
    const seen = c.record(u);
    const order = await placeOne(c, u);
    expect(seen.map((e) => e.status)).toEqual(['PLACED']);

    await c.ticker.tick();
    expect(seen.map((e) => e.status)).toEqual(['PLACED']);

    c.clock.advanceSeconds(45);
    await c.ticker.tick();
    await c.ticker.tick();
    expect(seen.map((e) => e.status)).toEqual(['PLACED', 'ACCEPTED']);
    expect(seen[1]).toMatchObject({ order_id: order.id, user_id: u, at: '2026-01-01T12:00:45.000Z', can_cancel: true });

    // A long pause (server busy or restarted): every missed stage is written and published, oldest first.
    c.clock.advanceMinutes(10);
    await c.ticker.tick();
    expect(seen.map((e) => e.status)).toEqual(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']);
    expect(seen.at(-1)).toMatchObject({ minutes_remaining: 0, can_cancel: false });
    expect(await statuses(order.id)).toEqual(['ACCEPTED', 'DELIVERED', 'OUT_FOR_DELIVERY', 'PLACED', 'PREPARING']);

    c.clock.advanceMinutes(10);
    await c.ticker.tick();
    expect(seen).toHaveLength(5);
  });

  it('publishes nothing more for a cancelled order', async () => {
    const c = makeCtx(h.db, ids);
    const u = await c.user({ diet: 'veg' });
    const seen = c.record(u);
    const order = await placeOne(c, u);
    unwrap(await c.service.cancel(u, { order_id: order.id }));
    c.clock.advanceMinutes(10);
    await c.ticker.tick();
    expect(seen.map((e) => e.status)).toEqual(['PLACED', 'CANCELLED']);
    expect(await statuses(order.id)).toEqual(['CANCELLED', 'PLACED']);
  });

  it('two tickers racing on the same database publish a status only once in total', async () => {
    const c = makeCtx(h.db, ids);
    const u = await c.user({ diet: 'veg' });
    const order = await placeOne(c, u);
    const bus = createOrderEventBus();
    const seen: string[] = [];
    bus.subscribe(u, (e) => seen.push(e.status));
    const other = createOrderTicker({ db: h.db, clock: c.clock, ids, bus });
    const mine: string[] = [];
    c.bus.subscribe(u, (e) => mine.push(e.status));
    c.clock.advanceSeconds(46);
    await Promise.all([c.ticker.tick(), other.tick()]);
    expect([...seen, ...mine]).toEqual(['ACCEPTED']);
    expect(await statuses(order.id)).toEqual(['ACCEPTED', 'PLACED']);
  });

  it('does not overlap ticks', async () => {
    const c = makeCtx(h.db, ids);
    const a = c.ticker.tick();
    const b = c.ticker.tick();
    expect(a).toBe(b);
    await a;
  });

  it('runs on its interval once started, and stop() waits for the tick in flight', async () => {
    const c = makeCtx(h.db, ids);
    const u = await c.user({ diet: 'veg' });
    const seen = c.record(u);
    await placeOne(c, u);
    const ticker = createOrderTicker({ db: h.db, clock: c.clock, ids, bus: c.bus, intervalMs: 10 });
    c.clock.advanceSeconds(46);
    ticker.start();
    ticker.start();
    await vi.waitFor(() => expect(seen.map((e) => e.status)).toEqual(['PLACED', 'ACCEPTED']));
    await ticker.stop();
    c.clock.advanceMinutes(10);
    await new Promise((r) => setTimeout(r, 50));
    expect(seen).toHaveLength(2);
  });

  it('rests when no order is active and wakes for a new one', async () => {
    const db = await createTestDb({ seed: true });
    try {
      const c = makeCtx(db.db, ids);
      const u = await c.user({ diet: 'veg' });
      const seen = c.record(u);
      const transactions = vi.spyOn(db.db, 'transaction');
      const ticker = createOrderTicker({ db: db.db, clock: c.clock, ids, bus: c.bus, intervalMs: 5, restAfterTicks: 3 });
      ticker.start();
      await vi.waitFor(() => expect(transactions).toHaveBeenCalledTimes(3));
      await new Promise((r) => setTimeout(r, 60));
      expect(transactions).toHaveBeenCalledTimes(3);
      await placeOne(c, u);
      c.clock.advanceSeconds(46);
      await vi.waitFor(() => expect(seen.map((e) => e.status)).toEqual(['PLACED', 'ACCEPTED']));
      await ticker.stop();
    } finally {
      await db.close();
    }
  });

  it('reports a failed tick and keeps running', async () => {
    const gone = await createTestDb();
    await gone.close();
    const onError = vi.fn();
    const ticker = createOrderTicker({
      db: gone.db,
      clock: new FakeClock(),
      ids,
      bus: createOrderEventBus(),
      intervalMs: 5,
      onError,
    });
    await expect(ticker.tick()).rejects.toThrow();
    ticker.start();
    await vi.waitFor(() => expect(onError.mock.calls.length).toBeGreaterThanOrEqual(2));
    await ticker.stop();
  });
});
