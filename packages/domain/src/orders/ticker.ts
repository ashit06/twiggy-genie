import { inArray, sql } from 'drizzle-orm';
import { orderEvents, orders, type Database } from '@twiggy/db';
import type { BackgroundTask, Clock, IdGenerator, OrderEventBus, OrderStatusEvent } from '@twiggy/contracts';
import { syncEvents } from './rows';

// One-second ticker (LLD 6). Each tick finds orders that are not yet DELIVERED
// or CANCELLED, writes an order_events row for every status they have reached
// and publishes one bus event per row it inserted. The unique (order_id,
// status) key means a status is published once, even if place or cancel wrote
// some rows first. Main.ts starts it after the server listens.

export interface OrderTicker extends BackgroundTask {
  /** Run one tick now. Resolves to the number of events published. */
  tick(): Promise<number>;
}

export interface OrderTickerDeps {
  db: Database;
  clock: Clock;
  ids: IdGenerator;
  bus: OrderEventBus;
  intervalMs?: number;
  onError?: (error: unknown) => void;
}

export function createOrderTicker(deps: OrderTickerDeps): OrderTicker {
  const intervalMs = deps.intervalMs ?? 1000;
  const onError = deps.onError ?? ((e: unknown) => console.error('[orders] tick failed:', e instanceof Error ? e.message : e));
  let timer: ReturnType<typeof setInterval> | null = null;
  let running: Promise<number> | null = null;

  async function runTick(): Promise<number> {
    const now = deps.clock.now();
    const events = await deps.db.transaction(async (tx) => {
      // SKIP LOCKED: an order being cancelled right now is handled next tick,
      // after the cancel has committed, so no stage is written past a cancel.
      const active = await tx
        .select()
        .from(orders)
        .where(
          sql`NOT EXISTS (SELECT 1 FROM ${orderEvents} WHERE ${orderEvents.orderId} = ${orders.id} AND ${orderEvents.status} IN ('DELIVERED', 'CANCELLED'))`,
        )
        .for('update', { skipLocked: true });
      if (!active.length) return [] as OrderStatusEvent[];
      const known = await tx
        .select({ orderId: orderEvents.orderId, status: orderEvents.status })
        .from(orderEvents)
        .where(inArray(orderEvents.orderId, active.map((o) => o.id)));
      const byOrder = new Map<string, Set<string>>();
      for (const k of known) {
        const set = byOrder.get(k.orderId) ?? new Set<string>();
        set.add(k.status);
        byOrder.set(k.orderId, set);
      }
      const out: OrderStatusEvent[] = [];
      for (const row of active) out.push(...(await syncEvents(tx, row, now, deps.ids, byOrder.get(row.id))));
      return out;
    });
    for (const event of events) deps.bus.publish(event);
    return events.length;
  }

  const tick = (): Promise<number> => {
    // Never overlap: a slow tick makes the next one wait for it.
    running ??= runTick().finally(() => {
      running = null;
    });
    return running;
  };

  return {
    name: 'order-ticker',
    tick,
    start() {
      if (timer) return;
      timer = setInterval(() => {
        tick().catch(onError);
      }, intervalMs);
      timer.unref?.();
    },
    async stop() {
      if (timer) clearInterval(timer);
      timer = null;
      // Let an in-flight tick finish before the caller closes the database.
      await running?.catch(() => undefined);
    },
  };
}
