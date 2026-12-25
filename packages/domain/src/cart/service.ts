import { and, asc, eq, sql } from 'drizzle-orm';
import {
  MAX_QUANTITY,
  MIN_QUANTITY,
  err,
  ok,
  okVoid,
  warning,
  type AddToCartInput,
  type Cart,
  type CartItem,
  type CartMutationOutput,
  type CartService,
  type CatalogService,
  type Clock,
  type Dish,
  type GuardrailService,
  type IdGenerator,
  type Profile,
  type ProfileService,
  type Restaurant,
  type Result,
  type UpdateCartInput,
  type ViewCartOutput,
  type Warning,
} from '@twiggy/contracts';
import { cartItems, carts, type Database, type DbExecutor, groupCartShares, groupOrders, type Transaction } from '@twiggy/db';
import { cartEta } from '../catalog/geo';
import { checkAllergenList } from '../guardrails';

// CartService (LLD 2, 5). One cart per user, one restaurant per cart.
//
// Concurrency: every change runs in one transaction that first takes a row
// lock on the user's carts row (SELECT ... FOR UPDATE). Two requests for the
// same user therefore run one after the other: no lost quantity updates, no
// mixed-restaurant carts, and exactly one version bump per change. A user's
// first cart row is created with INSERT ... ON CONFLICT DO NOTHING on the
// unique user_id, so racing first adds still share one row.
//
// Guards: diet, allergens and open status come from the injected
// GuardrailService at add time (and whenever a quantity goes up). Another
// city is only a warning here; preview and place block it (the orders module).

export interface CartDeps {
  db: Database;
  catalog: CatalogService;
  guardrails: GuardrailService;
  profile: ProfileService;
  clock: Clock;
  ids: IdGenerator;
}

export interface CartRow {
  id: string;
  userId: string;
  restaurantId: string | null;
  version: number;
}

export interface CartLine {
  dishId: string;
  quantity: number;
}

/** Lock (creating if needed) the user's cart row inside `tx`. the orders module can use this to read and clear the cart in its own transaction. */
export async function lockCart(tx: Transaction, userId: string, ids: IdGenerator, now: Date): Promise<{ cart: CartRow; lines: CartLine[] }> {
  let [row] = await tx.select().from(carts).where(eq(carts.userId, userId)).for('update');
  if (!row) {
    await tx.insert(carts).values({ id: ids.id('crt'), userId, restaurantId: null, version: 0, updatedAt: now }).onConflictDoNothing({ target: carts.userId });
    [row] = await tx.select().from(carts).where(eq(carts.userId, userId)).for('update');
  }
  if (!row) throw new Error('cart row missing after insert');
  const lines = await tx
    .select({ dishId: cartItems.dishId, quantity: cartItems.quantity })
    .from(cartItems)
    .where(eq(cartItems.cartId, row.id))
    .orderBy(asc(cartItems.dishId));
  return { cart: { id: row.id, userId: row.userId, restaurantId: row.restaurantId, version: row.version }, lines };
}

/** Read the cart without locking, in one statement so version and lines agree. */
export async function readCart(db: DbExecutor, userId: string): Promise<{ cart: CartRow | null; lines: CartLine[] }> {
  const rows = await db
    .select({
      id: carts.id,
      userId: carts.userId,
      restaurantId: carts.restaurantId,
      version: carts.version,
      dishId: cartItems.dishId,
      quantity: cartItems.quantity,
    })
    .from(carts)
    .leftJoin(cartItems, eq(cartItems.cartId, carts.id))
    .where(eq(carts.userId, userId))
    .orderBy(asc(cartItems.dishId));
  const first = rows[0];
  if (!first) return { cart: null, lines: [] };
  return {
    cart: { id: first.id, userId: first.userId, restaurantId: first.restaurantId, version: first.version },
    lines: rows.filter((r) => r.dishId !== null && r.quantity !== null).map((r) => ({ dishId: r.dishId!, quantity: r.quantity! })),
  };
}

/** Empty a locked cart and bump its version. For the orders module's place transaction. */
export async function clearLockedCart(tx: Transaction, cart: CartRow, now: Date): Promise<void> {
  await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
  await tx
    .update(carts)
    .set({ restaurantId: null, version: sql`${carts.version} + 1`, updatedAt: now })
    .where(eq(carts.id, cart.id));
}

const isValidQuantity = (q: number, min: number) => Number.isInteger(q) && q >= min && q <= MAX_QUANTITY;

function invalidQuantity(quantity: unknown, min: number) {
  return err('INVALID_QUANTITY', `Quantity must be a whole number from ${min} to ${MAX_QUANTITY}.`, {
    details: { quantity, min, max: MAX_QUANTITY },
    next_step: `Ask the user for a whole number from ${min} to ${MAX_QUANTITY}.`,
  });
}

type Mutation = { mode: 'add'; replaceCart: boolean; extra: readonly string[] } | { mode: 'set' };

/** A cart change made inside a caller's transaction (B4 group orders). Never replaces the cart. */
export interface LockedMutation {
  dish_id: string;
  quantity: number;
  /** add: adds to the line, guarded. set: sets the line, 0 removes; guarded only when it grows. */
  mode: 'add' | 'set';
}

export interface RealCartService extends CartService {
  /**
   * The same guarded add/set as add_to_cart and update_cart, inside `tx`, for
   * `profile` (the caller already read it through the profile service). Locks
   * the cart row like every other cart change.
   */
  mutateIn(tx: Transaction, userId: string, input: LockedMutation, profile: Profile): Promise<Result<CartMutationOutput>>;
}

export function createCartService(deps: CartDeps): RealCartService {
  const { db, catalog, guardrails, clock, ids } = deps;

  const findDish = (raw: string): Dish | null => catalog.getDish(raw.trim().toUpperCase());

  function view(cart: CartRow | null, lines: readonly CartLine[], profile: Profile): Cart {
    const restaurant = cart?.restaurantId ? catalog.getRestaurant(cart.restaurantId) : null;
    const items: CartItem[] = [];
    for (const line of lines) {
      const d = catalog.getDish(line.dishId);
      if (!d) continue;
      items.push({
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
      });
    }
    const hasItems = Boolean(restaurant && items.length);
    return {
      restaurant: hasItems && restaurant ? { id: restaurant.id, name: restaurant.name, city: restaurant.city, is_open: restaurant.is_open } : null,
      items,
      total: items.reduce((s, i) => s + i.line_total, 0),
      eta: hasItems && restaurant ? cartEta(restaurant, profile.address, items.map((i) => i.prep_minutes)) : null,
      version: cart?.version ?? 0,
    };
  }

  function cityWarnings(cart: Cart, profile: Profile): Warning[] {
    const r = cart.restaurant ? catalog.getRestaurant(cart.restaurant.id) : null;
    if (!r) return [];
    const area = guardrails.checkDeliveryArea(r, profile.address);
    if (area.ok) return [];
    return [
      warning('OUT_OF_DELIVERY_AREA', `${area.error.message} Preview and place will refuse this cart.`, {
        restaurant_id: r.id,
        restaurant_city: r.city,
        address_city: profile.address.city,
      }),
    ];
  }

  /**
   * Lines the current profile no longer allows (an allergen or diet change
   * after they were added). Shown on view_cart so a client is told before
   * preview_order refuses them (attack finding 8). Closed restaurants and
   * other cities have their own messages.
   */
  function blockedLineWarnings(cart: Cart, profile: Profile): Warning[] {
    const r = cart.restaurant ? catalog.getRestaurant(cart.restaurant.id) : null;
    if (!r) return [];
    const out: Warning[] = [];
    for (const item of cart.items) {
      const dish = catalog.getDish(item.dish_id);
      if (!dish) continue;
      const g = guardrails.assertDishAllowed(dish, { ...r, is_open: true }, profile);
      if (g.ok) continue;
      out.push(
        warning('CART_ITEM_BLOCKED', `${dish.name} (${dish.id}) is in the cart but no longer fits the profile: ${g.error.message} preview_order will refuse this cart.`, {
          dish_id: dish.id,
          code: g.error.code,
          next_step: `Remove it with update_cart (dish_id ${dish.id}, quantity 0) and offer a safe dish instead.`,
        }),
      );
    }
    if (!r.is_open) {
      out.push(
        warning('CART_ITEM_BLOCKED', `${r.name} is closed right now; preview_order will refuse this cart.`, { restaurant_id: r.id, code: 'RESTAURANT_CLOSED' }),
      );
    }
    return out;
  }

  async function snapshot(tx: Transaction, cartId: string, profile: Profile): Promise<{ cart: Cart; warnings: Warning[] }> {
    const [row] = await tx.select().from(carts).where(eq(carts.id, cartId));
    const lines = await tx
      .select({ dishId: cartItems.dishId, quantity: cartItems.quantity })
      .from(cartItems)
      .where(eq(cartItems.cartId, cartId))
      .orderBy(asc(cartItems.dishId));
    const cart = view(row ? { id: row.id, userId: row.userId, restaurantId: row.restaurantId, version: row.version } : null, lines, profile);
    return { cart, warnings: cityWarnings(cart, profile) };
  }

  async function bump(tx: Transaction, cartId: string, restaurantId: string | null) {
    await tx
      .update(carts)
      .set({ restaurantId, version: sql`${carts.version} + 1`, updatedAt: clock.now() })
      .where(eq(carts.id, cartId));
  }

  /** Guard a dish for this user. City is not checked here (a warning, added from the cart view). */
  function guard(dish: Dish, restaurant: Restaurant, profile: Profile, extra: readonly string[]): Result<{ warnings: Warning[] }> {
    return guardrails.assertDishAllowed(dish, restaurant, profile, extra);
  }

  function conflict(cartRestaurantId: string, dishRestaurant: Restaurant) {
    const current = catalog.getRestaurant(cartRestaurantId);
    const currentName = current?.name ?? cartRestaurantId;
    return err('CART_RESTAURANT_CONFLICT', `Your cart has dishes from ${currentName}. A cart holds one restaurant at a time.`, {
      details: {
        cart_restaurant: { id: cartRestaurantId, name: currentName },
        dish_restaurant: { id: dishRestaurant.id, name: dishRestaurant.name },
      },
      next_step: `Ask the user whether to empty the cart from ${currentName}. Only if they agree, call add_to_cart again with replace_cart: true.`,
    });
  }

  /**
   * An open group order stays with its restaurant: friends chose from that
   * menu, and switching would drop their dishes. The caller holds the cart
   * lock, which every writer of a group or its shares takes too, so a plain
   * read is enough (and taking the group lock here would invert the lock order).
   */
  async function groupHold(tx: Transaction, userId: string, restaurant: Restaurant) {
    const [group] = await tx
      .select({ id: groupOrders.id, restaurantId: groupOrders.restaurantId, expiresAt: groupOrders.expiresAt })
      .from(groupOrders)
      .where(and(eq(groupOrders.hostUserId, userId), eq(groupOrders.status, 'open')))
      .limit(1);
    if (!group?.restaurantId || group.restaurantId === restaurant.id) return null;
    if (group.expiresAt <= clock.now()) {
      // The group is over and closes at its next touch; its shares must not claim the new dishes.
      await tx.delete(groupCartShares).where(eq(groupCartShares.groupId, group.id));
      return null;
    }
    const name = catalog.getRestaurant(group.restaurantId)?.name ?? group.restaurantId;
    return err('CART_RESTAURANT_CONFLICT', `Your group order is with ${name}, so the cart cannot switch to ${restaurant.name}.`, {
      details: { cart_restaurant: { id: group.restaurantId, name }, dish_restaurant: { id: restaurant.id, name: restaurant.name } },
      next_step: `Offer a dish from ${name}. To switch restaurants, the user must first close the group order in the Twiggy web app; replace_cart does not help here.`,
    });
  }

  /** Quantity and dish checks that need no database. */
  function resolve(dishIdRaw: string, quantity: number, m: Mutation): Result<{ dish: Dish; restaurant: Restaurant }> {
    const min = m.mode === 'add' ? MIN_QUANTITY : 0;
    if (typeof quantity !== 'number' || !isValidQuantity(quantity, min)) return invalidQuantity(quantity, min);
    const dish = findDish(dishIdRaw);
    if (!dish) {
      return err('DISH_NOT_FOUND', `No dish with id ${dishIdRaw}.`, {
        details: { dish_id: dishIdRaw },
        next_step: 'Use search_restaurants or get_menu to find dish ids (e.g. "D0001").',
      });
    }
    const restaurant = catalog.getRestaurant(dish.restaurant_id);
    if (!restaurant) return err('DISH_NOT_FOUND', `No dish with id ${dishIdRaw}.`, { details: { dish_id: dishIdRaw } });
    return ok({ dish, restaurant });
  }

  async function mutate(userId: string, dishIdRaw: string, quantity: number, m: Mutation): Promise<Result<CartMutationOutput>> {
    const r = resolve(dishIdRaw, quantity, m);
    if (!r.ok) return r;
    const p = await deps.profile.get(userId);
    if (!p.ok) return p;
    return db.transaction((tx) => apply(tx, userId, r.value.dish, r.value.restaurant, quantity, m, p.value));
  }

  async function apply(
    tx: Transaction,
    userId: string,
    dish: Dish,
    restaurant: Restaurant,
    quantity: number,
    m: Mutation,
    profile: Profile,
  ): Promise<Result<CartMutationOutput>> {
    const extra = m.mode === 'add' ? m.extra : [];
    const { cart, lines } = await lockCart(tx, userId, ids, clock.now());
    const existing = lines.find((l) => l.dishId === dish.id);
    const current = existing?.quantity ?? 0;
    const next = m.mode === 'add' ? current + quantity : quantity;
    let guardWarnings: Warning[] = [];

    if (m.mode === 'set' && quantity === 0) {
      if (!existing) {
        // Already absent: update_cart is idempotent, so a retried remove succeeds and changes nothing (no version bump).
        return ok(await snapshot(tx, cart.id, profile));
      }
      await tx.delete(cartItems).where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dish.id)));
      await bump(tx, cart.id, lines.length > 1 ? cart.restaurantId : null);
      const s = await snapshot(tx, cart.id, profile);
      return ok(s);
    }

    if (next > MAX_QUANTITY) {
      return err('INVALID_QUANTITY', `At most ${MAX_QUANTITY} of one dish; your cart already has ${current} of ${dish.name}.`, {
        details: { dish_id: dish.id, in_cart: current, requested: quantity, max: MAX_QUANTITY },
        next_step: `Add at most ${MAX_QUANTITY - current} more, or use update_cart to set the quantity.`,
      });
    }

    if (next === current) {
      // Nothing changes (update_cart to the same quantity): no version bump.
      const s = await snapshot(tx, cart.id, profile);
      return ok(s);
    }

    // Raising a quantity or adding a dish re-runs the guards with the current profile.
    if (next > current) {
      const g = guard(dish, restaurant, profile, extra);
      if (!g.ok) return g;
      guardWarnings = g.value.warnings;
    }

    // One restaurant per cart. Another restaurant's dish needs replace_cart (after asking the user).
    const cartRestaurantId = lines.length ? (cart.restaurantId ?? catalog.getDish(lines[0]!.dishId)?.restaurant_id ?? null) : null;
    if (cartRestaurantId !== null && cartRestaurantId !== restaurant.id) {
      if (!(m.mode === 'add' && m.replaceCart)) return conflict(cartRestaurantId, restaurant);
      const locked = await groupHold(tx, userId, restaurant);
      if (locked) return locked;
      await tx.delete(cartItems).where(eq(cartItems.cartId, cart.id));
    }
    if (!lines.length) {
      const locked = await groupHold(tx, userId, restaurant);
      if (locked) return locked;
    }
    // `existing` is always from this restaurant, so it survives a replace.
    if (existing) {
      await tx
        .update(cartItems)
        .set({ quantity: next })
        .where(and(eq(cartItems.cartId, cart.id), eq(cartItems.dishId, dish.id)));
    } else {
      await tx.insert(cartItems).values({ cartId: cart.id, dishId: dish.id, quantity: next });
    }
    await bump(tx, cart.id, restaurant.id);
    const s = await snapshot(tx, cart.id, profile);
    return ok({ cart: s.cart, warnings: [...guardWarnings, ...s.warnings] });
  }

  return {
    async mutateIn(tx: Transaction, userId: string, input: LockedMutation, profile: Profile): Promise<Result<CartMutationOutput>> {
      const m: Mutation = input.mode === 'add' ? { mode: 'add', replaceCart: false, extra: [] } : { mode: 'set' };
      const r = resolve(input.dish_id, input.quantity, m);
      if (!r.ok) return r;
      return apply(tx, userId, r.value.dish, r.value.restaurant, input.quantity, m, profile);
    },

    async get(userId: string): Promise<Result<ViewCartOutput>> {
      const p = await deps.profile.get(userId);
      if (!p.ok) return p;
      const { cart, lines } = await readCart(db, userId);
      const v = view(cart, lines, p.value);
      return ok({ cart: v, warnings: [...cityWarnings(v, p.value), ...blockedLineWarnings(v, p.value)] });
    },

    async add(userId: string, input: AddToCartInput) {
      const extra = checkAllergenList(input.exclude_allergens, 'exclude_allergens');
      if (!extra.ok) return extra;
      return mutate(userId, input.dish_id, input.quantity, {
        mode: 'add',
        replaceCart: input.replace_cart ?? false,
        extra: extra.value,
      });
    },

    update(userId: string, input: UpdateCartInput) {
      return mutate(userId, input.dish_id, input.quantity, { mode: 'set' });
    },

    async clear(userId: string): Promise<Result<void>> {
      await db.transaction(async (tx) => {
        const { cart, lines } = await lockCart(tx, userId, ids, clock.now());
        if (lines.length || cart.restaurantId) await clearLockedCart(tx, cart, clock.now());
      });
      return okVoid();
    },
  };
}
