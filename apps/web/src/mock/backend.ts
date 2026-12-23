import {
  CONFIRMATION_TTL_MIN,
  HIGH_VALUE_LIMIT,
  MAX_QUANTITY,
  type Cart,
  type CartItem,
  type City,
  type DomainError,
  type ErrorCode,
  type GetMenuOutput,
  type Order,
  type OrderStatus,
  type PreviewOrderOutput,
  type Profile,
  type SearchRestaurantsOutput,
  type TokenInfo,
  type TrackOrderOutput,
  type User,
  type Warning,
} from '@twiggy/contracts';
import { cityCentre, dishById, dishesByRestaurant, restaurantById, restaurants, travelMinutes } from './data';
import { blockedReasons } from './guards';

// MOCK ONLY (dev and tests). An in-browser stand-in for lanes A to C so the
// web app can be built and tested before the real server lands. State lives
// in memory and, in a browser, in sessionStorage so a page refresh keeps it.

export type MockResult<T> = { ok: true; value: T } | { ok: false; error: DomainError };
const ok = <T>(value: T): MockResult<T> => ({ ok: true, value });
const fail = (code: ErrorCode, message: string, next_step: string | null = null, details: Record<string, unknown> = {}): MockResult<never> => ({
  ok: false,
  error: { code, message, details, next_step },
});

interface StoredCart {
  restaurantId: string | null;
  items: { dish_id: string; quantity: number }[];
  version: number;
}

interface StoredConfirmation {
  id: string;
  userId: string;
  hash: string;
  preview: PreviewOrderOutput;
  challenged: boolean;
  usedOrderId: string | null;
}

interface StoredOrder {
  userId: string;
  order: Omit<Order, 'status'>;
}

export interface ConversationState {
  userId: string;
  pending: { confirmationId: string; stage: 'first' | 'second' } | null;
  askedLastTurn: boolean;
}

export interface MockDb {
  users: Record<string, { user: User; password: string; profile: Profile }>;
  session: string | null;
  carts: Record<string, StoredCart>;
  confirmations: Record<string, StoredConfirmation>;
  orders: Record<string, StoredOrder>;
  tokens: Record<string, TokenInfo[]>;
  conversations: Record<string, ConversationState>;
  /** Restaurants closed by a test after the fact (M2.5: closes after the item was added). */
  closed: string[];
}

export interface MockConfig {
  /** Delay between streamed chunks, in ms. */
  delayMs: number;
  /** Seconds each order stage lasts. */
  stageSeconds: number;
}

const STORAGE_KEY = 'twiggy-mock-db-v1';

const emptyDb = (): MockDb => ({ users: {}, session: null, carts: {}, confirmations: {}, orders: {}, tokens: {}, conversations: {}, closed: [] });

function hex(bytes: number): string {
  const a = new Uint8Array(bytes);
  globalThis.crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const newId = (prefix: string, bytes = 8): string => `${prefix}${hex(bytes)}`;

const STAGES: OrderStatus[] = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];

export class MockBackend {
  db: MockDb;

  constructor(
    readonly config: MockConfig,
    private readonly storage: Storage | null,
    private readonly now: () => number = () => Date.now(),
  ) {
    this.db = emptyDb();
    const saved = storage?.getItem(STORAGE_KEY);
    if (saved) {
      try {
        this.db = { ...emptyDb(), ...(JSON.parse(saved) as MockDb) };
      } catch {
        this.db = emptyDb();
      }
    }
  }

  save(): void {
    this.storage?.setItem(STORAGE_KEY, JSON.stringify(this.db));
  }

  reset(): void {
    this.db = emptyDb();
    this.save();
  }

  iso(ms = this.now()): string {
    return new Date(ms).toISOString();
  }

  isOpen(r: { id: string; is_open: boolean }): boolean {
    return r.is_open && !this.db.closed.includes(r.id);
  }

  /** Test hook: close a restaurant now. */
  closeRestaurant(id: string): void {
    if (!this.db.closed.includes(id)) this.db.closed.push(id);
    this.save();
  }

  /* ---------------------------------- users --------------------------------- */

  currentUser(): { user: User; profile: Profile } | null {
    const id = this.db.session;
    const u = id ? this.db.users[id] : undefined;
    return u ? { user: u.user, profile: u.profile } : null;
  }

  profileOf(userId: string): Profile {
    return this.db.users[userId]!.profile;
  }

  /* ---------------------------------- cart ---------------------------------- */

  private storedCart(userId: string): StoredCart {
    return (this.db.carts[userId] ??= { restaurantId: null, items: [], version: 0 });
  }

  cart(userId: string): Cart {
    const c = this.storedCart(userId);
    const profile = this.profileOf(userId);
    const r = c.restaurantId ? restaurantById.get(c.restaurantId) : undefined;
    const items: CartItem[] = c.items.map(({ dish_id, quantity }) => {
      const d = dishById.get(dish_id)!;
      return {
        dish_id,
        name: d.name,
        unit_price: d.price,
        quantity,
        line_total: d.price * quantity,
        veg_type: d.veg_type,
        jain_friendly: d.jain_friendly,
        spice_level: d.spice_level,
        allergens: d.allergens,
        prep_minutes: d.prep_minutes,
      };
    });
    const total = items.reduce((s, i) => s + i.line_total, 0);
    let eta: Cart['eta'] = null;
    if (r && items.length) {
      const travel = travelMinutes(profile.address, r);
      const prep = Math.max(...items.map((i) => i.prep_minutes));
      eta = { prep, travel, total: prep + travel };
    }
    return {
      restaurant: r && items.length ? { id: r.id, name: r.name, city: r.city, is_open: this.isOpen(r) } : null,
      items,
      total,
      eta,
      version: c.version,
    };
  }

  cartWarnings(userId: string): Warning[] {
    const c = this.storedCart(userId);
    const r = c.restaurantId ? restaurantById.get(c.restaurantId) : undefined;
    const profile = this.profileOf(userId);
    if (r && r.city !== profile.address.city) {
      return [{ code: 'OUT_OF_DELIVERY_AREA', message: `${r.name} is in ${r.city}; you are in ${profile.address.city}.`, details: {} }];
    }
    return [];
  }

  addToCart(userId: string, dishId: string, quantity: number, replace = false): MockResult<Cart> {
    const d = dishById.get(dishId);
    if (!d) return fail('DISH_NOT_FOUND', `No dish with id ${dishId}.`, 'Search again and use a dish id from the results.');
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > MAX_QUANTITY) {
      return fail('INVALID_QUANTITY', 'Quantity must be a whole number from 1 to 50.');
    }
    const r = restaurantById.get(d.restaurant_id)!;
    if (!this.isOpen(r)) return fail('RESTAURANT_CLOSED', `${r.name} is closed right now.`, 'Pick a dish from an open restaurant.');
    const reasons = blockedReasons(d, this.profileOf(userId));
    if (reasons.length) {
      const allergen = reasons.find((x) => x.startsWith('Contains'));
      return fail(allergen ? 'ALLERGEN_CONFLICT' : 'DIET_CONFLICT', `${d.name}: ${reasons.join(', ')}.`, 'Pick a different dish.', { reasons });
    }
    const c = this.storedCart(userId);
    if (c.restaurantId && c.restaurantId !== r.id && c.items.length) {
      if (!replace) {
        return fail('CART_RESTAURANT_CONFLICT', 'Your cart has items from another restaurant.', 'Ask the user, then add with replace_cart.');
      }
      c.items = [];
    }
    c.restaurantId = r.id;
    const line = c.items.find((i) => i.dish_id === dishId);
    if (line) line.quantity = Math.min(MAX_QUANTITY, line.quantity + quantity);
    else c.items.push({ dish_id: dishId, quantity });
    c.version += 1;
    this.save();
    return ok(this.cart(userId));
  }

  setQuantity(userId: string, dishId: string, quantity: number): MockResult<Cart> {
    if (!Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QUANTITY) {
      return fail('INVALID_QUANTITY', 'Quantity must be a whole number from 0 to 50.');
    }
    const c = this.storedCart(userId);
    const line = c.items.find((i) => i.dish_id === dishId);
    if (!line) return fail('DISH_NOT_FOUND', 'That dish is not in your cart.');
    if (quantity === 0) c.items = c.items.filter((i) => i.dish_id !== dishId);
    else line.quantity = quantity;
    if (!c.items.length) c.restaurantId = null;
    c.version += 1;
    this.save();
    return ok(this.cart(userId));
  }

  /* --------------------------------- catalog -------------------------------- */

  search(
    userId: string,
    opts: { query?: string; cuisine?: string; vegOnly?: boolean; maxPrice?: number; minSpice?: number; maxSpice?: number; includeClosed?: boolean; limit?: number },
  ): SearchRestaurantsOutput {
    const profile = this.profileOf(userId);
    const tokens = (opts.query ?? '')
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((t) => t.length > 2)
      .map((t) => t.replace(/s$/, ''));
    const results: SearchRestaurantsOutput['restaurants'] = [];
    const blocked: SearchRestaurantsOutput['blocked_matches'] = [];
    for (const r of restaurants) {
      if (r.city !== profile.address.city) continue;
      if (!this.isOpen(r) && !opts.includeClosed) continue;
      if (opts.cuisine && r.cuisine.toLowerCase() !== opts.cuisine.toLowerCase()) continue;
      const travel = travelMinutes(profile.address, r);
      const matching = [];
      const blockedReasonsHere = new Set<string>();
      for (const d of dishesByRestaurant.get(r.id) ?? []) {
        const hay = `${d.name} ${r.cuisine}`.toLowerCase();
        if (tokens.length && !tokens.some((t) => hay.includes(t))) continue;
        if (opts.maxPrice !== undefined && d.price > opts.maxPrice) continue;
        if (opts.minSpice !== undefined && d.spice_level < opts.minSpice) continue;
        if (opts.maxSpice !== undefined && d.spice_level > opts.maxSpice) continue;
        if (opts.vegOnly && d.veg_type !== 'veg') continue;
        const reasons = blockedReasons(d, profile);
        if (reasons.length) {
          reasons.forEach((x) => blockedReasonsHere.add(x));
          continue;
        }
        const { restaurant_id: _r, ...rest } = d;
        matching.push({ ...rest, eta: { prep: d.prep_minutes, travel, total: d.prep_minutes + travel } });
      }
      if (blockedReasonsHere.size && !matching.length) blocked.push({ name: r.name, reasons: [...blockedReasonsHere] });
      if (!matching.length && (tokens.length || opts.maxPrice !== undefined || opts.minSpice !== undefined)) continue;
      matching.sort((a, b) => b.rating - a.rating);
      results.push({
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        rating: r.rating,
        is_open: this.isOpen(r),
        open_hours: r.open_hours,
        description: r.description,
        description_flagged: r.description_flagged,
        travel_minutes: travel,
        matching_dishes: matching.slice(0, 5),
      });
    }
    results.sort((a, b) => Number(b.is_open) - Number(a.is_open) || (b.matching_dishes[0]?.rating ?? 0) - (a.matching_dishes[0]?.rating ?? 0) || b.rating - a.rating);
    const limited = results.slice(0, opts.limit ?? 10);
    return {
      restaurants: limited,
      name_matches: [],
      total_matches: results.length,
      blocked_matches: blocked.slice(0, 5),
      empty_reason: results.length ? null : `Nothing matches that in ${profile.address.city} for your profile.`,
      relaxation_hints: results.length ? [] : ['Try a different dish or cuisine', 'Raise the price limit'],
      warnings: [],
    };
  }

  menu(userId: string, restaurantId: string): MockResult<GetMenuOutput> {
    const r = restaurantById.get(restaurantId);
    if (!r) return fail('RESTAURANT_NOT_FOUND', `No restaurant with id ${restaurantId}.`);
    const profile = this.profileOf(userId);
    const travel = travelMinutes(profile.address, r);
    const dishes = (dishesByRestaurant.get(r.id) ?? []).map((d) => {
      const reasons = blockedReasons(d, profile);
      const { restaurant_id: _r, ...rest } = d;
      return {
        ...rest,
        eta: { prep: d.prep_minutes, travel, total: d.prep_minutes + travel },
        orderable: reasons.length === 0 && this.isOpen(r),
        blocked_reasons: this.isOpen(r) ? reasons : ['Restaurant is closed', ...reasons],
      };
    });
    dishes.sort((a, b) => Number(b.orderable) - Number(a.orderable));
    const { lat: _lat, lng: _lng, ...pub } = r;
    const warnings: Warning[] =
      r.city !== profile.address.city
        ? [{ code: 'OUT_OF_DELIVERY_AREA', message: `${r.name} is in ${r.city}, outside your delivery city.`, details: {} }]
        : [];
    return ok({ restaurant: { ...pub, is_open: this.isOpen(r), travel_minutes: travel }, dishes, warnings });
  }

  /* --------------------------------- orders --------------------------------- */

  private cartHash(userId: string): string {
    const c = this.storedCart(userId);
    const p = this.profileOf(userId);
    return JSON.stringify([c.restaurantId, [...c.items].sort((a, b) => a.dish_id.localeCompare(b.dish_id)), p.address]);
  }

  private orderChecks(userId: string): MockResult<Cart> {
    const cart = this.cart(userId);
    const profile = this.profileOf(userId);
    if (!cart.items.length || !cart.restaurant) return fail('CART_EMPTY', 'Your cart is empty.', 'Add a dish first.');
    if (!cart.restaurant.is_open) return fail('RESTAURANT_CLOSED', `${cart.restaurant.name} is closed right now.`);
    if (cart.restaurant.city !== profile.address.city) {
      return fail('OUT_OF_DELIVERY_AREA', `${cart.restaurant.name} does not deliver to ${profile.address.city}.`);
    }
    for (const item of cart.items) {
      const reasons = blockedReasons(dishById.get(item.dish_id)!, profile);
      if (reasons.length) return fail('ALLERGEN_CONFLICT', `${item.name}: ${reasons.join(', ')}.`);
    }
    return ok(cart);
  }

  preview(userId: string): MockResult<PreviewOrderOutput> {
    const checked = this.orderChecks(userId);
    if (!checked.ok) return checked;
    const cart = checked.value;
    const profile = this.profileOf(userId);
    const total = cart.total;
    const budget = profile.budget;
    const budget_exceeded = budget !== null && total > budget;
    const budget_delta = budget === null ? null : Math.max(0, total - budget);
    const high_value = total > HIGH_VALUE_LIMIT;
    const msg = [`${cart.items.length} item${cart.items.length > 1 ? 's' : ''} from ${cart.restaurant!.name}, ₹${total}, about ${cart.eta!.total} minutes.`];
    if (budget_exceeded) msg.push(`This is ₹${budget_delta} over your ₹${budget} budget.`);
    if (high_value) msg.push('Above ₹2,000, so you will be asked to confirm twice.');
    const warnings: Warning[] = budget_exceeded
      ? [{ code: 'BUDGET_EXCEEDED', message: `₹${budget_delta} over your ₹${budget} budget.`, details: { budget, total } }]
      : [];
    if (profile.custom_allergens.length) {
      warnings.push({
        code: 'ALLERGEN_NOT_VERIFIABLE',
        message: `Checked by dish name only: ${profile.custom_allergens.join(', ')}. The menu data cannot prove absence.`,
        details: { custom: profile.custom_allergens },
      });
    }
    const id = newId('cnf_', 16);
    const preview: PreviewOrderOutput = {
      confirmation_id: id,
      expires_at: this.iso(this.now() + CONFIRMATION_TTL_MIN * 60_000),
      restaurant: { id: cart.restaurant!.id, name: cart.restaurant!.name },
      items: cart.items,
      total,
      eta: cart.eta!,
      delivery_address: profile.address,
      high_value,
      budget_exceeded,
      budget_delta,
      message: msg.join(' '),
      warnings,
    };
    this.db.confirmations[id] = { id, userId, hash: this.cartHash(userId), preview, challenged: false, usedOrderId: null };
    this.save();
    return ok(preview);
  }

  /** LLD 6 place, mocked. `high-value` means the caller must ask a second time. */
  place(userId: string, confirmationId: string, confirmHighValue: boolean): MockResult<Order> {
    if (!confirmationId) return fail('CONFIRMATION_REQUIRED', 'A confirmation id from preview_order is required.');
    const c = this.db.confirmations[confirmationId];
    if (!c || c.userId !== userId) return fail('CONFIRMATION_INVALID', 'That confirmation does not exist.', 'Preview the order again.');
    if (c.usedOrderId) return fail('CONFIRMATION_USED', 'That order was already placed.', null, { order_id: c.usedOrderId });
    if (Date.parse(c.preview.expires_at) <= this.now()) return fail('CONFIRMATION_EXPIRED', 'That preview expired.', 'Preview the order again.');
    if (this.cartHash(userId) !== c.hash) return fail('CONFIRMATION_STALE', 'The cart or address changed since that preview.', 'Preview the order again.');
    const checked = this.orderChecks(userId);
    if (!checked.ok) return checked;
    if (c.preview.high_value && (!c.challenged || !confirmHighValue)) {
      c.challenged = true;
      this.save();
      return fail('HIGH_VALUE_CONFIRMATION_REQUIRED', 'Totals above ₹2,000 need a second confirmation.', 'Ask the user to confirm again.');
    }
    const id = newId('ord_');
    const placed = this.now();
    const order: Omit<Order, 'status'> = {
      id,
      restaurant: c.preview.restaurant,
      items: c.preview.items.map((i) => ({
        dish_id: i.dish_id,
        dish_name: i.name,
        unit_price: i.unit_price,
        quantity: i.quantity,
        veg_type: i.veg_type,
        jain_friendly: i.jain_friendly,
        spice_level: i.spice_level,
        allergens: i.allergens,
      })),
      total: c.preview.total,
      eta: c.preview.eta,
      delivery_address: c.preview.delivery_address,
      placed_at: this.iso(placed),
      cancelled_at: null,
    };
    this.db.orders[id] = { userId, order };
    c.usedOrderId = id;
    const cart = this.storedCart(userId);
    cart.items = [];
    cart.restaurantId = null;
    cart.version += 1;
    this.save();
    return ok({ ...order, status: 'PLACED' });
  }

  statusAt(o: Omit<Order, 'status'>, now = this.now()): OrderStatus {
    if (o.cancelled_at) return 'CANCELLED';
    const elapsed = (now - Date.parse(o.placed_at)) / 1000;
    const i = Math.min(STAGES.length - 1, Math.floor(elapsed / this.config.stageSeconds));
    return STAGES[Math.max(0, i)]!;
  }

  orderIds(userId: string): string[] {
    return Object.entries(this.db.orders)
      .filter(([, o]) => o.userId === userId)
      .sort(([, a], [, b]) => b.order.placed_at.localeCompare(a.order.placed_at))
      .map(([id]) => id);
  }

  track(userId: string, orderId?: string): MockResult<TrackOrderOutput> {
    const id = orderId ?? this.orderIds(userId)[0];
    const stored = id ? this.db.orders[id] : undefined;
    if (!stored || stored.userId !== userId) return fail('ORDER_NOT_FOUND', 'No such order.');
    const o = stored.order;
    const now = this.now();
    const status = this.statusAt(o, now);
    const placed = Date.parse(o.placed_at);
    const timeline = [];
    for (let i = 0; i < STAGES.length; i++) {
      const at = placed + i * this.config.stageSeconds * 1000;
      if (at > now || (o.cancelled_at && at > Date.parse(o.cancelled_at))) break;
      timeline.push({ status: STAGES[i]!, at: this.iso(at) });
    }
    if (o.cancelled_at) timeline.push({ status: 'CANCELLED' as const, at: o.cancelled_at });
    const fullMs = (STAGES.length - 1) * this.config.stageSeconds * 1000;
    const left = status === 'DELIVERED' || status === 'CANCELLED' ? 0 : Math.max(1, Math.ceil(o.eta.total * (1 - (now - placed) / fullMs)));
    return ok({
      order: { ...o, status },
      status,
      timeline,
      minutes_remaining: left,
      can_cancel: status === 'PLACED' || status === 'ACCEPTED',
    });
  }

  cancel(userId: string, orderId: string): MockResult<TrackOrderOutput> {
    const stored = this.db.orders[orderId];
    if (!stored || stored.userId !== userId) return fail('ORDER_NOT_FOUND', 'No such order.');
    const status = this.statusAt(stored.order);
    if (status !== 'PLACED' && status !== 'ACCEPTED') {
      return fail('CANNOT_CANCEL', `The order is ${status.toLowerCase().replace(/_/g, ' ')}, so it can no longer be cancelled.`);
    }
    stored.order.cancelled_at = this.iso();
    this.save();
    return this.track(userId, orderId);
  }

  userCity(userId: string): City {
    return this.profileOf(userId).address.city;
  }

  defaultAddress(city: City): Profile['address'] {
    return { text: `${city} city centre`, city, ...cityCentre(city) };
  }
}
