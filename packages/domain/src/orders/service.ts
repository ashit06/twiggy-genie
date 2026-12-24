import { and, desc, eq, gte, inArray, isNull, ne } from 'drizzle-orm';
import { confirmations, orderEvents, orderItems, orders, profiles, type Database, type Transaction } from '@twiggy/db';
import {
  CONFIRMATION_TTL_MIN,
  HIGH_VALUE_LIMIT,
  STAGE_SECONDS,
  err,
  ok,
  warning,
  type CancelOrderInput,
  type CancelOrderOutput,
  type CartItem,
  type CatalogService,
  type Clock,
  type Dish,
  type Eta,
  type GuardrailService,
  type IdGenerator,
  type Order,
  type OrderEventBus,
  type OrderService,
  type OrderStatusEvent,
  type PlaceOrderInput,
  type PlaceOrderOutput,
  type PreviewOrderOutput,
  type Profile,
  type ProfileService,
  type Restaurant,
  type Result,
  type StageSeconds,
  type TrackOrderInput,
  type TrackOrderOutput,
  type Warning,
} from '@twiggy/contracts';
import { cartHash } from './cart-hash';
import {
  clearCart,
  findOrder,
  loadItems,
  readCartLocked,
  syncEvents,
  timing,
  toOrder,
  toTrack,
  type LiveCart,
  type OrderRow,
} from './rows';
import { buildSchedule, canCancelStatus, statusAt } from './status';

// Real OrderService on Postgres (LLD 6). Cart, confirmations and orders are
// read from their tables inside the transaction; profile, catalogue and
// guardrails come through their service interfaces.
//
// The profile is read before each transaction opens, never inside it: a
// transaction holds a pooled connection, and a profile read on a second
// connection could wait forever when every connection is held by a place call.
// Inside the transaction the profile row is locked and its updated_at compared,
// so the guards always run on the profile that is current at commit.

export type OrderProfileSource = Pick<ProfileService, 'get'>;
export type OrderCatalog = Pick<CatalogService, 'getRestaurant' | 'getDish' | 'eta'>;
export type OrderGuardrails = Pick<GuardrailService, 'assertDishAllowed' | 'checkDeliveryArea'>;

/**
 * B4 group orders. When the user hosts an open group, `read` returns the
 * merged profile (every member's allergens, strictest diet) with a stamp of
 * what it was built from; `lock` locks those rows inside the transaction and
 * returns the stamp as stored now. Outside a group both stamps are null and
 * preview and place behave exactly as without these hooks.
 */
export interface OrderGroupHooks {
  read(userId: string): Promise<Result<{ profile: Profile; stamp: string | null }>>;
  /** Lock the group row (`share` for preview, `update` for place) and the members' profiles; the current stamp, or null. */
  lock(tx: Transaction, userId: string, mode: 'share' | 'update'): Promise<string | null>;
  /** The order committed: end the group. Called inside the place transaction, after `lock(tx, userId, 'update')`. */
  placed(tx: Transaction, userId: string, orderId: string, now: Date): Promise<void>;
}

export interface OrderServiceDeps {
  db: Database;
  clock: Clock;
  ids: IdGenerator;
  profiles: OrderProfileSource;
  catalog: OrderCatalog;
  guardrails: OrderGuardrails;
  bus: OrderEventBus;
  /** Simulated stage lengths; SIM_STAGE_SECONDS in the server config. */
  stageSeconds?: StageSeconds;
  /** How often place re-reads a profile that changed under it. Default 3. */
  profileAttempts?: number;
  /** B4 group orders. Absent: no user is ever in a group. */
  group?: OrderGroupHooks;
}

/** A cart that passed every check, ready to preview or to order. */
interface CheckedCart {
  restaurant: Restaurant;
  items: CartItem[];
  dishes: Dish[];
  total: number;
  eta: Eta;
  warnings: Warning[];
}

type PlaceOutcome =
  | { kind: 'done'; result: Result<PlaceOrderOutput>; events: OrderStatusEvent[] }
  | { kind: 'profile-changed' };

type PreviewOutcome = { kind: 'done'; result: Result<PreviewOrderOutput> } | { kind: 'profile-changed' };

/** Postgres SQLSTATE for a deadlock the server broke by aborting this transaction. */
const DEADLOCK_DETECTED = '40P01';

/** The SQLSTATE of a driver error, also when the query builder wraps it in `cause`. */
function sqlState(error: unknown): string | undefined {
  for (let e = error, depth = 0; e && typeof e === 'object' && depth < 5; depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    e = (e as { cause?: unknown }).cause;
  }
  return undefined;
}

/**
 * Postgres text cannot hold a NUL byte, so no stored id contains one, and a
 * query that binds one fails with an encoding error. Such an id is unknown.
 */
const storableId = (id: string): boolean => !id.includes('\u0000');

const PREVIEW_AGAIN = 'Call preview_order again and show the new preview to the user.';

export function createOrderService(deps: OrderServiceDeps): OrderService {
  return new PostgresOrderService(deps);
}

export class PostgresOrderService implements OrderService {
  private readonly stageSeconds: StageSeconds;
  private readonly profileAttempts: number;

  constructor(private readonly deps: OrderServiceDeps) {
    this.stageSeconds = deps.stageSeconds ?? { ...STAGE_SECONDS };
    this.profileAttempts = Math.max(1, deps.profileAttempts ?? 3);
  }

  /* -------------------------------- preview ------------------------------- */

  /** The profile the guards run on, and its group stamp (null outside a group). */
  private async readProfile(userId: string): Promise<Result<{ profile: Profile; stamp: string | null }>> {
    if (this.deps.group) return this.deps.group.read(userId);
    const profile = await this.deps.profiles.get(userId);
    return profile.ok ? ok({ profile: profile.value, stamp: null }) : profile;
  }

  async preview(userId: string): Promise<Result<PreviewOrderOutput>> {
    for (let attempt = 0; attempt < this.profileAttempts; attempt++) {
      const read = await this.readProfile(userId);
      if (!read.ok) return read;
      const outcome = await this.deps.db.transaction((tx) => this.previewInTransaction(tx, userId, read.value.profile, read.value.stamp));
      if (outcome.kind === 'done') return outcome.result;
    }
    return err('CONFIRMATION_STALE', 'Your group kept changing while the preview was being made. Nothing was ordered.', {
      next_step: PREVIEW_AGAIN,
    });
  }

  private async previewInTransaction(tx: Transaction, userId: string, p: Profile, readStamp: string | null): Promise<PreviewOutcome> {
    // B4: the group (if any) must still be the one the profile was merged from.
    // Locked before the cart, like every group writer.
    const stamp = this.deps.group ? await this.deps.group.lock(tx, userId, 'share') : null;
    if (stamp !== readStamp) return { kind: 'profile-changed' };
    const live = await readCartLocked(tx, userId, 'share');
    const checked = this.checkCart(live, p);
    if (!checked.ok) return { kind: 'done', result: checked };
    const c = checked.value;

    const now = this.deps.clock.now();
    const highValue = c.total > HIGH_VALUE_LIMIT;
    const budgetExceeded = p.budget !== null && c.total > p.budget;
    const budgetDelta = p.budget === null ? null : Math.max(0, c.total - p.budget);
    const warnings = [...c.warnings];
    if (budgetExceeded) {
      warnings.push(
        warning('BUDGET_EXCEEDED', `The total ₹${c.total} is ₹${budgetDelta} over your ₹${p.budget} budget.`, {
          total: c.total,
          budget: p.budget,
          budget_delta: budgetDelta,
        }),
      );
    }

    const snapshot: Omit<PreviewOrderOutput, 'confirmation_id'> = {
      expires_at: new Date(now.getTime() + CONFIRMATION_TTL_MIN * 60_000).toISOString(),
      restaurant: { id: c.restaurant.id, name: c.restaurant.name },
      items: c.items,
      total: c.total,
      eta: c.eta,
      delivery_address: { ...p.address },
      high_value: highValue,
      budget_exceeded: budgetExceeded,
      budget_delta: budgetDelta,
      message: previewMessage(c, p, highValue, budgetExceeded, budgetDelta),
      warnings,
    };
    const id = this.deps.ids.confirmationId();
    await tx.insert(confirmations).values({
      id,
      userId,
      cartHash: this.hash(userId, live, p),
      snapshot,
      total: c.total,
      highValue,
      budgetExceeded,
      createdAt: now,
      expiresAt: new Date(snapshot.expires_at),
      groupStamp: stamp,
    });
    return { kind: 'done', result: ok({ confirmation_id: id, ...snapshot }) };
  }

  /* --------------------------------- place -------------------------------- */

  async place(userId: string, input: PlaceOrderInput): Promise<Result<PlaceOrderOutput>> {
    const confirmationId = typeof input.confirmation_id === 'string' ? input.confirmation_id.trim() : '';
    if (!confirmationId) {
      return err('CONFIRMATION_REQUIRED', 'An order needs a confirmation id from preview_order and the user\'s consent.', {
        next_step: 'Call preview_order, show the preview to the user and ask them to confirm.',
      });
    }
    if (!storableId(confirmationId)) return this.invalidConfirmation();
    const confirmHighValue = input.confirm_high_value === true;

    let deadlocked = false;
    for (let attempt = 0; attempt < this.profileAttempts; attempt++) {
      const read = await this.readProfile(userId);
      if (!read.ok) return read;
      let outcome: PlaceOutcome;
      try {
        outcome = await this.deps.db.transaction((tx) =>
          this.placeInTransaction(tx, userId, confirmationId, confirmHighValue, read.value.profile, read.value.stamp),
        );
      } catch (error) {
        // A cart writer that locked cart_items before carts can form a lock
        // cycle with this transaction. Postgres then aborts one side; when it
        // is this one, nothing was written, so try again. The writer has
        // committed or rolled back by then, and the hash check decides.
        if (sqlState(error) !== DEADLOCK_DETECTED) throw error;
        deadlocked = true;
        continue;
      }
      deadlocked = false;
      if (outcome.kind === 'profile-changed') continue;
      // Publish only after commit, so a listener never sees an order that rolled back.
      for (const event of outcome.events) this.deps.bus.publish(event);
      return outcome.result;
    }
    return err(
      'CONFIRMATION_STALE',
      deadlocked
        ? 'Your cart kept changing while the order was being placed. Nothing was ordered.'
        : 'Your profile kept changing while the order was being placed. Nothing was ordered.',
      { next_step: PREVIEW_AGAIN },
    );
  }

  private invalidConfirmation() {
    // Unknown id and another user's id look the same (LLD 5.1).
    return err('CONFIRMATION_INVALID', 'That confirmation id is not valid for you.', { next_step: PREVIEW_AGAIN });
  }

  private async placeInTransaction(
    tx: Transaction,
    userId: string,
    confirmationId: string,
    confirmHighValue: boolean,
    profile: Profile,
    readStamp: string | null,
  ): Promise<PlaceOutcome> {
    const done = (result: Result<PlaceOrderOutput>, events: OrderStatusEvent[] = []): PlaceOutcome => ({
      kind: 'done',
      result,
      events,
    });

    // 1. The confirmation, by id and user, locked. Concurrent calls queue here.
    const [cnf] = await tx
      .select()
      .from(confirmations)
      .where(and(eq(confirmations.id, confirmationId), eq(confirmations.userId, userId)))
      .for('update');
    if (!cnf) return done(this.invalidConfirmation());
    // 2. Already used.
    if (cnf.usedAt && !cnf.orderId) {
      // Voided (used_at without an order) because another preview of this
      // user placed an order (attack finding 7). An older preview can never
      // place a second order.
      return done(
        err('CONFIRMATION_STALE', 'Another preview of yours was placed after this one was made, so this preview no longer counts. Nothing was ordered.', {
          next_step: 'Use track_order to show the order that was placed. Call preview_order again only if the user wants another order.',
        }),
      );
    }
    if (cnf.usedAt) {
      return done(
        err('CONFIRMATION_USED', 'This confirmation was already used to place an order.', {
          details: { order_id: cnf.orderId },
          next_step: 'Use track_order to follow that order. Preview again only if the user wants another order.',
        }),
      );
    }
    // 3. Expired. Read the clock after the lock: a call may have waited on it.
    const now = this.deps.clock.now();
    if (now.getTime() >= cnf.expiresAt.getTime()) {
      return done(
        err('CONFIRMATION_EXPIRED', `The preview expired after ${CONFIRMATION_TTL_MIN} minutes.`, {
          details: { expires_at: cnf.expiresAt.toISOString() },
          next_step: PREVIEW_AGAIN,
        }),
      );
    }

    // The profile read before this transaction must still be the stored one.
    // FOR SHARE holds off a profile update until this order commits.
    const [stored] = await tx
      .select({ updatedAt: profiles.updatedAt })
      .from(profiles)
      .where(eq(profiles.userId, userId))
      .for('share');
    if (stored && stored.updatedAt.getTime() !== Date.parse(profile.updated_at)) return { kind: 'profile-changed' };

    // B4: lock the group and its members' profiles until this order commits,
    // so nobody can join, leave or change an allergy in between. A group that
    // changed since the profile was read means re-reading it; one that changed
    // since the preview makes the preview stale: the user agreed to a cart
    // checked for other people.
    const stamp = this.deps.group ? await this.deps.group.lock(tx, userId, 'update') : null;
    if (stamp !== readStamp) return { kind: 'profile-changed' };
    if ((cnf.groupStamp ?? null) !== stamp) {
      return done(
        err('CONFIRMATION_STALE', 'The group changed after the preview (someone joined, left or changed a dietary need). Nothing was ordered.', {
          next_step: PREVIEW_AGAIN,
        }),
      );
    }

    // 4. The live cart and address must hash to what was previewed. The cart
    // row is locked, so no cart change can slip in before this order commits.
    const live = await readCartLocked(tx, userId, 'update');
    if (this.hash(userId, live, profile) !== cnf.cartHash) {
      // Attack finding 7: when the cart changed because another preview of
      // this user was placed meanwhile (its place call skipped this row while
      // this call held it locked), void this preview too, so rebuilding the
      // same cart later cannot revive it. Any other stale preview keeps its
      // row: restoring the previewed cart makes it valid again (T10).
      const [placedSince] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(and(eq(orders.userId, userId), gte(orders.placedAt, cnf.createdAt), ne(orders.confirmationId, cnf.id)))
        .limit(1);
      if (placedSince) await tx.update(confirmations).set({ usedAt: now }).where(eq(confirmations.id, cnf.id));
      return done(
        err('CONFIRMATION_STALE', 'The cart or delivery address changed after the preview. Nothing was ordered.', {
          next_step: PREVIEW_AGAIN,
        }),
      );
    }

    // 5. Open, city, allergen and diet checks again, with the current profile.
    const checked = this.checkCart(live, profile);
    if (!checked.ok) return done(checked);
    const c = checked.value;

    // 6. Second confirmation above the limit. The challenge write must commit,
    // so this returns (never throws) and the transaction commits.
    if (cnf.highValue) {
      if (!cnf.challengedAt) {
        await tx.update(confirmations).set({ challengedAt: now }).where(eq(confirmations.id, cnf.id));
        return done(this.highValueError(cnf.total));
      }
      if (!confirmHighValue) return done(this.highValueError(cnf.total));
    }

    // 7. Insert the order with frozen items and address, mark the
    // confirmation used, clear the cart.
    const orderId = this.deps.ids.id('ord');
    const row: OrderRow = {
      id: orderId,
      userId,
      restaurantId: c.restaurant.id,
      deliveryAddress: { ...profile.address },
      total: c.total,
      etaMinutes: c.eta.total,
      etaPrep: c.eta.prep,
      etaTravel: c.eta.travel,
      placedAt: now,
      schedule: buildSchedule(now, this.stageSeconds),
      cancelledAt: null,
      confirmationId: cnf.id,
    };
    await tx.insert(orders).values(row);
    const itemRows = c.items.map((i) => ({
      orderId,
      dishId: i.dish_id,
      dishName: i.name,
      unitPrice: i.unit_price,
      quantity: i.quantity,
      vegType: i.veg_type,
      jainFriendly: i.jain_friendly,
      spiceLevel: i.spice_level,
      allergens: [...i.allergens],
    }));
    await tx.insert(orderItems).values(itemRows);
    const events = await syncEvents(tx, row, now, this.deps.ids);
    await tx.update(confirmations).set({ usedAt: now, orderId }).where(eq(confirmations.id, cnf.id));
    // Void this user's other unused previews in the same transaction: used_at
    // without an order id. A row another place call holds locked is skipped,
    // not waited for (no deadlock); that call then finds the cart cleared and
    // answers CONFIRMATION_STALE.
    await tx
      .update(confirmations)
      .set({ usedAt: now })
      .where(
        inArray(
          confirmations.id,
          tx
            .select({ id: confirmations.id })
            .from(confirmations)
            .where(and(eq(confirmations.userId, userId), isNull(confirmations.usedAt), ne(confirmations.id, cnf.id)))
            .for('update', { skipLocked: true }),
        ),
      );
    await clearCart(tx, live, now);
    if (stamp !== null) await this.deps.group!.placed(tx, userId, orderId, now);

    return done(ok({ order: toOrder(row, itemRows, c.restaurant.name, now) }), events);
  }

  private highValueError(total: number) {
    return err(
      'HIGH_VALUE_CONFIRMATION_REQUIRED',
      `The total ₹${total} is above ₹${HIGH_VALUE_LIMIT}. Ask the user to confirm this amount a second time.`,
      {
        details: { total, limit: HIGH_VALUE_LIMIT },
        next_step: 'After a second explicit yes from the user, call place_order again with confirm_high_value: true.',
      },
    );
  }

  /* ------------------------------ track, list ----------------------------- */

  async track(userId: string, input: TrackOrderInput): Promise<Result<TrackOrderOutput>> {
    const db = this.deps.db;
    let row: OrderRow | null;
    // An empty or blank id means "no id": the latest order (attack finding 8).
    const orderId = typeof input.order_id === 'string' && input.order_id.trim() ? input.order_id.trim() : undefined;
    if (orderId !== undefined) {
      row = storableId(orderId) ? await findOrder(db, userId, orderId) : null;
    } else {
      const [latest] = await db
        .select()
        .from(orders)
        .where(eq(orders.userId, userId))
        .orderBy(desc(orders.placedAt), desc(orders.id))
        .limit(1);
      row = latest ?? null;
    }
    if (!row) {
      return err('ORDER_NOT_FOUND', orderId !== undefined ? `No order ${orderId.slice(0, 80)}.` : 'You have no orders yet.', {
        next_step: 'Use the order id returned by place_order.',
      });
    }
    const items = (await loadItems(db, [row.id])).get(row.id) ?? [];
    return ok(toTrack(row, items, this.restaurantName(row.restaurantId), this.deps.clock.now()));
  }

  async list(userId: string): Promise<Result<Order[]>> {
    const db = this.deps.db;
    const rows = await db
      .select()
      .from(orders)
      .where(eq(orders.userId, userId))
      .orderBy(desc(orders.placedAt), desc(orders.id));
    const items = await loadItems(
      db,
      rows.map((r) => r.id),
    );
    const now = this.deps.clock.now();
    return ok(rows.map((r) => toOrder(r, items.get(r.id) ?? [], this.restaurantName(r.restaurantId), now)));
  }

  /* -------------------------------- cancel -------------------------------- */

  async cancel(userId: string, input: CancelOrderInput): Promise<Result<CancelOrderOutput>> {
    if (!storableId(input.order_id)) return err('ORDER_NOT_FOUND', `No order ${input.order_id}.`);
    const outcome = await this.deps.db.transaction(async (tx) => {
      const row = await findOrder(tx, userId, input.order_id, 'update');
      if (!row) return { result: err('ORDER_NOT_FOUND', `No order ${input.order_id}.`), events: [] };
      const now = this.deps.clock.now();
      const status = statusAt(timing(row), now);
      if (!canCancelStatus(status)) {
        return {
          result: err(
            'CANNOT_CANCEL',
            status === 'CANCELLED'
              ? 'This order is already cancelled.'
              : `The order is ${status}; it can be cancelled only before the kitchen starts preparing it.`,
            { details: { status } },
          ),
          events: [],
        };
      }
      await tx
        .update(orders)
        .set({ cancelledAt: now })
        .where(and(eq(orders.id, row.id), eq(orders.userId, userId)));
      const cancelled: OrderRow = { ...row, cancelledAt: now };
      const known = await tx
        .select({ status: orderEvents.status })
        .from(orderEvents)
        .where(eq(orderEvents.orderId, row.id));
      const events = await syncEvents(tx, cancelled, now, this.deps.ids, new Set(known.map((k) => k.status)));
      const items = (await loadItems(tx, [row.id])).get(row.id) ?? [];
      const view = toTrack(cancelled, items, this.restaurantName(row.restaurantId), now);
      return { result: ok({ order: view.order, status: view.status }) as Result<CancelOrderOutput>, events };
    });
    for (const event of outcome.events) this.deps.bus.publish(event);
    return outcome.result;
  }

  /* -------------------------------- helpers ------------------------------- */

  private restaurantName(id: string): string {
    return this.deps.catalog.getRestaurant(id)?.name ?? id;
  }

  private hash(userId: string, live: LiveCart, profile: Profile): string {
    return cartHash({
      userId,
      restaurantId: live.restaurantId,
      lines: live.lines.map((l) => ({
        dish_id: l.dishId,
        quantity: l.quantity,
        // An unknown dish hashes with price 0; checkCart rejects it anyway.
        unit_price: this.deps.catalog.getDish(l.dishId)?.price ?? 0,
      })),
      address: profile.address,
    });
  }

  /** Not empty, restaurant open and in the delivery city, every dish allowed for this profile. */
  private checkCart(live: LiveCart, profile: Profile): Result<CheckedCart> {
    if (!live.lines.length) {
      return err('CART_EMPTY', 'Your cart is empty.', { next_step: 'Add a dish with add_to_cart first.' });
    }
    const { catalog, guardrails } = this.deps;
    const dishes: Dish[] = [];
    for (const line of live.lines) {
      const dish = catalog.getDish(line.dishId);
      if (!dish) return err('DISH_NOT_FOUND', `Dish ${line.dishId} is no longer on the menu.`, { next_step: 'Remove it from the cart.' });
      dishes.push(dish);
    }
    const restaurantId = live.restaurantId ?? dishes[0]!.restaurant_id;
    const restaurant = catalog.getRestaurant(restaurantId);
    if (!restaurant) return err('RESTAURANT_NOT_FOUND', `Restaurant ${restaurantId} was not found.`);
    if (dishes.some((d) => d.restaurant_id !== restaurant.id)) {
      return err('CART_RESTAURANT_CONFLICT', 'Your cart holds dishes from more than one restaurant.', {
        next_step: 'Keep dishes from one restaurant only.',
      });
    }
    if (!restaurant.is_open) {
      return err('RESTAURANT_CLOSED', `${restaurant.name} is closed right now.`, {
        details: { restaurant_id: restaurant.id },
        next_step: 'Pick an open restaurant.',
      });
    }
    const area = guardrails.checkDeliveryArea(restaurant, profile.address);
    if (!area.ok) return area;

    const warnings: Warning[] = [];
    const seen = new Set<string>();
    for (const dish of dishes) {
      const allowed = guardrails.assertDishAllowed(dish, restaurant, profile);
      if (!allowed.ok) return allowed;
      for (const w of allowed.value.warnings) {
        const key = `${w.code}:${w.message}`;
        if (!seen.has(key)) {
          seen.add(key);
          warnings.push(w);
        }
      }
    }

    const items: CartItem[] = live.lines.map((line, i) => {
      const d = dishes[i]!;
      return {
        dish_id: d.id,
        name: d.name,
        unit_price: d.price,
        quantity: line.quantity,
        line_total: d.price * line.quantity,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: [...d.allergens],
        prep_minutes: d.prep_minutes,
      };
    });
    const total = items.reduce((sum, i) => sum + i.line_total, 0);
    const eta = catalog.eta(restaurant, profile.address, Math.max(...dishes.map((d) => d.prep_minutes)));
    return ok({ restaurant, items, dishes, total, eta, warnings });
  }
}

function customOf(w: Warning): string[] {
  const list = (w.details as { custom?: unknown }).custom;
  return Array.isArray(list) ? list.filter((x): x is string => typeof x === 'string') : [];
}

function previewMessage(
  c: CheckedCart,
  p: Profile,
  highValue: boolean,
  budgetExceeded: boolean,
  budgetDelta: number | null,
): string {
  const count = c.items.reduce((n, i) => n + i.quantity, 0);
  const parts = [
    `${count} item${count === 1 ? '' : 's'} from ${c.restaurant.name}, total ₹${c.total}, arriving in about ${c.eta.total} minutes at ${p.address.text}.`,
  ];
  // An allergen the menu data cannot prove absent must reach the person, not
  // only the warnings list (attack finding 1).
  const custom = [...new Set(c.warnings.filter((w) => w.code === 'ALLERGEN_NOT_VERIFIABLE').flatMap((w) => customOf(w)))].sort();
  if (custom.length) {
    parts.push(
      `Allergy note: ${custom.map((x) => `"${x}"`).join(', ')} could only be checked by dish name; the menu data cannot prove these dishes are free of ${custom.length === 1 ? 'it' : 'them'}. Tell the user before they confirm.`,
    );
  }
  if (budgetExceeded) parts.push(`This is ₹${budgetDelta} over your ₹${p.budget} budget.`);
  if (highValue) parts.push(`The total is above ₹${HIGH_VALUE_LIMIT}, so placing it needs a second confirmation.`);
  parts.push('Show this preview to the user and place the order only after they say yes.');
  return parts.join(' ');
}
