import { and, eq, inArray } from 'drizzle-orm';
import {
  cartItems,
  carts,
  orderEvents,
  orderItems,
  orders,
  type DbExecutor,
} from '@twiggy/db';
import type {
  Allergen,
  IdGenerator,
  Order,
  OrderItem,
  OrderStatus,
  OrderStatusEvent,
  TrackOrderOutput,
  VegType,
} from '@twiggy/contracts';
import { canCancelStatus, minutesRemaining, statusAt, timelineAt, type OrderTiming } from './status';

// Table access shared by the order service and the ticker. Every query on a
// user-owned table filters by user id, except the ticker's scan of active
// orders, which serves no user directly.

export type OrderRow = typeof orders.$inferSelect;
export type OrderItemRow = typeof orderItems.$inferSelect;

export interface LiveCart {
  /** Null when the user has never had a cart row. */
  cartId: string | null;
  restaurantId: string | null;
  version: number;
  /** Sorted by dish id, so previews and hashes are deterministic. */
  lines: { dishId: string; quantity: number }[];
}

/**
 * Read the user's cart and lock its row: `share` for preview (blocks writers
 * until the confirmation row is written), `update` for place (also blocks
 * other place and cart calls until the order commits). Cart writers must
 * update the carts row in the same transaction as any cart_items change.
 */
export async function readCartLocked(tx: DbExecutor, userId: string, lock: 'share' | 'update'): Promise<LiveCart> {
  const [cart] = await tx
    .select({ id: carts.id, restaurantId: carts.restaurantId, version: carts.version })
    .from(carts)
    .where(eq(carts.userId, userId))
    .for(lock);
  if (!cart) return { cartId: null, restaurantId: null, version: 0, lines: [] };
  const lines = await tx
    .select({ dishId: cartItems.dishId, quantity: cartItems.quantity })
    .from(cartItems)
    .where(eq(cartItems.cartId, cart.id))
    .orderBy(cartItems.dishId);
  return { cartId: cart.id, restaurantId: cart.restaurantId, version: cart.version, lines };
}

/** Empty the cart after an order. Bumps the version like any other cart change. */
export async function clearCart(tx: DbExecutor, cart: LiveCart, now: Date): Promise<void> {
  if (!cart.cartId) return;
  await tx.delete(cartItems).where(eq(cartItems.cartId, cart.cartId));
  await tx
    .update(carts)
    .set({ restaurantId: null, version: cart.version + 1, updatedAt: now })
    .where(eq(carts.id, cart.cartId));
}

export async function loadItems(tx: DbExecutor, orderIds: readonly string[]): Promise<Map<string, OrderItemRow[]>> {
  const byOrder = new Map<string, OrderItemRow[]>();
  if (!orderIds.length) return byOrder;
  const rows = await tx
    .select()
    .from(orderItems)
    .where(inArray(orderItems.orderId, [...orderIds]))
    .orderBy(orderItems.orderId, orderItems.dishId);
  for (const row of rows) {
    const list = byOrder.get(row.orderId) ?? [];
    list.push(row);
    byOrder.set(row.orderId, list);
  }
  return byOrder;
}

export const timing = (row: Pick<OrderRow, 'schedule' | 'cancelledAt'>): OrderTiming => ({
  schedule: row.schedule,
  cancelledAt: row.cancelledAt,
});

function toItem(row: OrderItemRow): OrderItem {
  return {
    dish_id: row.dishId,
    dish_name: row.dishName,
    unit_price: row.unitPrice,
    quantity: row.quantity,
    veg_type: row.vegType as VegType,
    jain_friendly: row.jainFriendly,
    spice_level: row.spiceLevel,
    allergens: row.allergens as Allergen[],
  };
}

/** The one order shape (LLD 5). Status is computed at `now`. */
export function toOrder(row: OrderRow, items: readonly OrderItemRow[], restaurantName: string, now: Date): Order {
  return {
    id: row.id,
    restaurant: { id: row.restaurantId, name: restaurantName },
    status: statusAt(timing(row), now),
    items: items.map(toItem),
    total: row.total,
    eta: { prep: row.etaPrep, travel: row.etaTravel, total: row.etaMinutes },
    delivery_address: row.deliveryAddress,
    placed_at: row.placedAt.toISOString(),
    cancelled_at: row.cancelledAt ? row.cancelledAt.toISOString() : null,
  };
}

export function toTrack(row: OrderRow, items: readonly OrderItemRow[], restaurantName: string, now: Date): TrackOrderOutput {
  const order = toOrder(row, items, restaurantName, now);
  return {
    order,
    status: order.status,
    timeline: timelineAt(timing(row), now),
    minutes_remaining: minutesRemaining(timing(row), now),
    can_cancel: canCancelStatus(order.status),
  };
}

/**
 * Write an order_events row for every status reached by `now` that has none
 * yet, and return a bus event for each row this call inserted. The unique
 * (order_id, status) key makes this safe to repeat and to race: a status is
 * inserted, and so published, once.
 */
export async function syncEvents(
  tx: DbExecutor,
  row: Pick<OrderRow, 'id' | 'userId' | 'schedule' | 'cancelledAt'>,
  now: Date,
  ids: IdGenerator,
  known?: ReadonlySet<string>,
): Promise<OrderStatusEvent[]> {
  const reached = timelineAt(timing(row), now).filter((e) => !known?.has(e.status));
  if (!reached.length) return [];
  const inserted = await tx
    .insert(orderEvents)
    .values(reached.map((e) => ({ id: ids.id('evt'), orderId: row.id, status: e.status, createdAt: new Date(e.at) })))
    .onConflictDoNothing()
    .returning({ status: orderEvents.status });
  const fresh = new Set(inserted.map((r) => r.status));
  const current = statusAt(timing(row), now);
  const remaining = minutesRemaining(timing(row), now);
  return reached
    .filter((e) => fresh.has(e.status))
    .map((e) => ({
      order_id: row.id,
      user_id: row.userId,
      status: e.status as OrderStatus,
      at: e.at,
      minutes_remaining: remaining,
      can_cancel: canCancelStatus(current),
    }));
}

/** One order of one user, optionally locked. */
export async function findOrder(
  tx: DbExecutor,
  userId: string,
  orderId: string,
  lock?: 'update',
): Promise<OrderRow | null> {
  const q = tx
    .select()
    .from(orders)
    .where(and(eq(orders.id, orderId), eq(orders.userId, userId)));
  const [row] = lock ? await q.for(lock) : await q;
  return row ?? null;
}
