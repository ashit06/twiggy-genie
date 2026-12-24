import { createHash } from 'node:crypto';
import {
  CANCELLABLE_STATUSES,
  CONFIRMATION_TTL_MIN,
  HIGH_VALUE_LIMIT,
  err,
  ok,
  type BackgroundTask,
  type CancelOrderInput,
  type CatalogService,
  type GuardrailService,
  type Order,
  type OrderEventBus,
  type OrderEventListener,
  type OrderSchedule,
  type OrderService,
  type OrderStatus,
  type OrderStatusEvent,
  type PlaceOrderInput,
  type PreviewOrderOutput,
  type Profile,
  type ProfileService,
  type Result,
  type TrackOrderInput,
  type TrackOrderOutput,
} from '@twiggy/contracts';
import type { FakeCartService } from './cart.fake';
import type { FakeContext, FakeOrder } from './store';

// FAKE OrderService, event bus and ticker. Implements the LLD 6 checks in
// memory (no transactions, no locking). the orders module builds the real one on
// Postgres; only that one can prove one order per confirmation under load.

const STAGES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;

export class FakeOrderEventBus implements OrderEventBus {
  private listeners = new Set<{ userId: string; orderId?: string; fn: OrderEventListener }>();
  publish(event: OrderStatusEvent): void {
    for (const l of this.listeners) {
      if (l.userId === event.user_id && (!l.orderId || l.orderId === event.order_id)) l.fn(event);
    }
  }
  subscribe(userId: string, fn: OrderEventListener, orderId?: string) {
    const entry = { userId, orderId, fn };
    this.listeners.add(entry);
    return () => void this.listeners.delete(entry);
  }
}

export function fakeStatusAt(o: Pick<FakeOrder, 'schedule' | 'cancelledAt'>, now: Date): OrderStatus {
  if (o.cancelledAt && o.cancelledAt <= now) return 'CANCELLED';
  let status: OrderStatus = 'PLACED';
  for (const s of STAGES) if (new Date(o.schedule[s]) <= now) status = s;
  return status;
}

export class FakeOrderService implements OrderService {
  constructor(
    private readonly ctx: FakeContext,
    private readonly guards: GuardrailService,
    private readonly catalog: CatalogService,
    private readonly cart: FakeCartService,
    private readonly profiles: ProfileService,
    readonly bus: FakeOrderEventBus,
  ) {}

  private cartHash(userId: string, p: Profile): string {
    const c = this.ctx.store.cart(userId);
    const items = [...c.items.entries()]
      .map(([id, q]) => [id, q, this.catalog.getDish(id)?.price ?? 0] as const)
      .sort((a, b) => a[0].localeCompare(b[0]));
    return createHash('sha256').update(JSON.stringify([userId, c.restaurantId, items, p.address.lat, p.address.lng, p.address.text])).digest('hex');
  }

  /** Open, city and dish guards on the live cart with the current profile. */
  private checkCart(userId: string, p: Profile): Result<null> {
    const c = this.ctx.store.cart(userId);
    if (!c.items.size || !c.restaurantId) return err('CART_EMPTY', 'Your cart is empty.', { next_step: 'Add a dish first.' });
    const r = this.catalog.getRestaurant(c.restaurantId)!;
    if (!r.is_open) return err('RESTAURANT_CLOSED', `${r.name} is closed.`);
    const area = this.guards.checkDeliveryArea(r, p.address);
    if (!area.ok) return area;
    for (const id of c.items.keys()) {
      const g = this.guards.assertDishAllowed(this.catalog.getDish(id)!, r, p);
      if (!g.ok) return g;
    }
    return ok(null);
  }

  async preview(userId: string): Promise<Result<PreviewOrderOutput>> {
    const pr = await this.profiles.get(userId);
    if (!pr.ok) return pr;
    const p = pr.value;
    const check = this.checkCart(userId, p);
    if (!check.ok) return check;
    const cart = this.cart.view(userId, p);
    const now = this.ctx.clock.now();
    const high_value = cart.total > HIGH_VALUE_LIMIT;
    const budget_exceeded = p.budget !== null && cart.total > p.budget;
    const budget_delta = p.budget === null ? null : Math.max(0, cart.total - p.budget);
    const parts = [`${cart.items.length} item(s) from ${cart.restaurant!.name}, total ₹${cart.total}, about ${cart.eta!.total} min.`];
    if (budget_exceeded) parts.push(`This is ₹${budget_delta} over your ₹${p.budget} budget.`);
    if (high_value) parts.push(`Above ₹${HIGH_VALUE_LIMIT}: placing will ask for a second confirmation.`);
    parts.push('Show this to the user and ask before placing.');
    const preview: PreviewOrderOutput = {
      confirmation_id: this.ctx.ids.confirmationId(),
      expires_at: new Date(now.getTime() + CONFIRMATION_TTL_MIN * 60_000).toISOString(),
      restaurant: { id: cart.restaurant!.id, name: cart.restaurant!.name },
      items: cart.items,
      total: cart.total,
      eta: cart.eta!,
      delivery_address: p.address,
      high_value,
      budget_exceeded,
      budget_delta,
      message: parts.join(' '),
      warnings: [],
    };
    this.ctx.store.confirmations.set(preview.confirmation_id, {
      id: preview.confirmation_id,
      userId,
      cartHash: this.cartHash(userId, p),
      snapshot: preview,
      total: cart.total,
      highValue: high_value,
      challengedAt: null,
      expiresAt: new Date(preview.expires_at),
      usedAt: null,
      orderId: null,
    });
    return ok(preview);
  }

  async place(userId: string, input: PlaceOrderInput) {
    if (!input.confirmation_id.trim()) return err('CONFIRMATION_REQUIRED', 'Call preview_order and get the user\'s consent first.', { next_step: 'Call preview_order.' });
    const cnf = this.ctx.store.confirmations.get(input.confirmation_id);
    if (!cnf || cnf.userId !== userId) return err('CONFIRMATION_INVALID', 'Unknown confirmation id.', { next_step: 'Call preview_order again.' });
    if (cnf.usedAt) return err('CONFIRMATION_USED', 'This confirmation was already used.', { details: { order_id: cnf.orderId } });
    const now = this.ctx.clock.now();
    if (cnf.expiresAt <= now) return err('CONFIRMATION_EXPIRED', 'The preview expired.', { next_step: 'Call preview_order again.' });
    const pr = await this.profiles.get(userId);
    if (!pr.ok) return pr;
    const p = pr.value;
    if (this.cartHash(userId, p) !== cnf.cartHash) return err('CONFIRMATION_STALE', 'The cart or address changed after the preview.', { next_step: 'Call preview_order again and show the new preview.' });
    const check = this.checkCart(userId, p);
    if (!check.ok) return check;
    if (cnf.highValue && (!cnf.challengedAt || !input.confirm_high_value)) {
      cnf.challengedAt ??= now;
      return err('HIGH_VALUE_CONFIRMATION_REQUIRED', `The total ₹${cnf.total} is above ₹${HIGH_VALUE_LIMIT}. Ask the user to confirm again.`, {
        details: { total: cnf.total },
        next_step: 'After a second explicit yes, call place_order again with confirm_high_value: true.',
      });
    }
    const s = this.ctx.stageSeconds;
    const at = (secs: number) => new Date(now.getTime() + secs * 1000).toISOString();
    const schedule: OrderSchedule = {
      PLACED: now.toISOString(),
      ACCEPTED: at(s.PLACED),
      PREPARING: at(s.PLACED + s.ACCEPTED),
      OUT_FOR_DELIVERY: at(s.PLACED + s.ACCEPTED + s.PREPARING),
      DELIVERED: at(s.PLACED + s.ACCEPTED + s.PREPARING + s.OUT_FOR_DELIVERY),
    };
    const snap = cnf.snapshot;
    const order: Omit<Order, 'status'> = {
      id: this.ctx.ids.id('ord'),
      restaurant: snap.restaurant,
      items: snap.items.map((i) => ({ dish_id: i.dish_id, dish_name: i.name, unit_price: i.unit_price, quantity: i.quantity, veg_type: i.veg_type, jain_friendly: i.jain_friendly, spice_level: i.spice_level, allergens: i.allergens })),
      total: snap.total,
      eta: snap.eta,
      delivery_address: structuredClone(p.address),
      placed_at: now.toISOString(),
      cancelled_at: null,
    };
    this.ctx.store.orders.set(order.id, { userId, order, schedule, cancelledAt: null, lastPublished: 'PLACED' });
    cnf.usedAt = now;
    cnf.orderId = order.id;
    await this.cart.clear(userId);
    const full = { ...order, status: 'PLACED' as const };
    this.publish(this.ctx.store.orders.get(order.id)!, now);
    return ok({ order: full });
  }

  private view(o: FakeOrder, now: Date): TrackOrderOutput {
    const status = fakeStatusAt(o, now);
    const timeline = STAGES.filter((s) => new Date(o.schedule[s]) <= now && (!o.cancelledAt || new Date(o.schedule[s]) <= o.cancelledAt)).map((s) => ({ status: s as OrderStatus, at: o.schedule[s] }));
    if (o.cancelledAt) timeline.push({ status: 'CANCELLED', at: o.cancelledAt.toISOString() });
    const remainingMs = new Date(o.schedule.DELIVERED).getTime() - now.getTime();
    const done = status === 'DELIVERED' || status === 'CANCELLED';
    return {
      order: { ...o.order, status, cancelled_at: o.cancelledAt?.toISOString() ?? null },
      status,
      timeline,
      minutes_remaining: done ? 0 : Math.max(0, Math.ceil(remainingMs / 60_000)),
      can_cancel: CANCELLABLE_STATUSES.includes(status),
    };
  }

  private find(userId: string, orderId?: string): FakeOrder | null {
    if (orderId) {
      const o = this.ctx.store.orders.get(orderId);
      return o && o.userId === userId ? o : null;
    }
    const mine = [...this.ctx.store.orders.values()].filter((o) => o.userId === userId);
    return mine.sort((a, b) => b.order.placed_at.localeCompare(a.order.placed_at))[0] ?? null;
  }

  async track(userId: string, input: TrackOrderInput) {
    const o = this.find(userId, input.order_id);
    if (!o) return err('ORDER_NOT_FOUND', input.order_id ? `No order ${input.order_id}.` : 'You have no orders yet.');
    return ok(this.view(o, this.ctx.clock.now()));
  }

  async cancel(userId: string, input: CancelOrderInput) {
    const o = this.find(userId, input.order_id);
    if (!o) return err('ORDER_NOT_FOUND', `No order ${input.order_id}.`);
    const now = this.ctx.clock.now();
    const status = fakeStatusAt(o, now);
    if (!CANCELLABLE_STATUSES.includes(status)) return err('CANNOT_CANCEL', `The order is ${status}; it can be cancelled only before preparation starts.`, { details: { status } });
    o.cancelledAt = now;
    this.publish(o, now);
    const v = this.view(o, now);
    return ok({ order: v.order, status: v.status });
  }

  async list(userId: string) {
    const now = this.ctx.clock.now();
    return ok(
      [...this.ctx.store.orders.values()]
        .filter((o) => o.userId === userId)
        .sort((a, b) => b.order.placed_at.localeCompare(a.order.placed_at))
        .map((o) => this.view(o, now).order),
    );
  }

  private publish(o: FakeOrder, now: Date) {
    const v = this.view(o, now);
    o.lastPublished = v.status;
    this.bus.publish({ order_id: o.order.id, user_id: o.userId, status: v.status, at: now.toISOString(), minutes_remaining: v.minutes_remaining, can_cancel: v.can_cancel });
  }

  /** Publish every order whose status changed since the last tick. */
  tick(): void {
    const now = this.ctx.clock.now();
    for (const o of this.ctx.store.orders.values()) {
      if (fakeStatusAt(o, now) !== o.lastPublished) this.publish(o, now);
    }
  }

  ticker(intervalMs = 1000): BackgroundTask {
    let timer: ReturnType<typeof setInterval> | null = null;
    return {
      name: 'fake-order-ticker',
      start: () => {
        timer ??= setInterval(() => this.tick(), intervalMs);
        timer.unref?.();
      },
      stop: () => {
        if (timer) clearInterval(timer);
        timer = null;
      },
    };
  }
}
