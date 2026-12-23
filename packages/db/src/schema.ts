import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import type { Address, OrderSchedule } from '@twiggy/contracts';

// LLD section 2. Money is integer rupees; times are timestamptz. Ids are text
// (dataset ids such as R001 / D0001 unchanged; generated ids carry a prefix).

const tstz = (name: string) => timestamp(name, { withTimezone: true, mode: 'date' });
const created = () => tstz('created_at').notNull().defaultNow();
const textArray = (name: string) => text(name).array().notNull().default(sql`'{}'::text[]`);

export const users = pgTable('users', {
  id: text('id').primaryKey(),
  email: text('email').unique(),
  passwordHash: text('password_hash'),
  isEval: boolean('is_eval').notNull().default(false),
  createdAt: created(),
});

export const profiles = pgTable(
  'profiles',
  {
    userId: text('user_id')
      .primaryKey()
      .references(() => users.id, { onDelete: 'cascade' }),
    diet: text('diet').notNull(),
    allergens: textArray('allergens'),
    customAllergens: textArray('custom_allergens'),
    budget: integer('budget'),
    addressText: text('address_text').notNull(),
    city: text('city').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [
    check('profiles_diet_check', sql`${t.diet} IN ('veg', 'jain', 'eggetarian', 'nonveg')`),
    check('profiles_budget_check', sql`${t.budget} IS NULL OR ${t.budget} > 0`),
  ],
);

export const tokens = pgTable(
  'tokens',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull().unique(),
    kind: text('kind').notNull(),
    label: text('label'),
    createdAt: created(),
    expiresAt: tstz('expires_at'),
    revokedAt: tstz('revoked_at'),
    lastUsedAt: tstz('last_used_at'),
  },
  (t) => [
    check('tokens_kind_check', sql`${t.kind} IN ('session', 'mcp', 'eval', 'internal')`),
    index('tokens_user_idx').on(t.userId),
  ],
);

export const restaurants = pgTable(
  'restaurants',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    city: text('city').notNull(),
    cuisine: text('cuisine').notNull(),
    /** Audit only. Never served (LLD 7). */
    descriptionRaw: text('description_raw').notNull(),
    descriptionSafe: text('description_safe').notNull(),
    descriptionFlagged: boolean('description_flagged').notNull(),
    lat: doublePrecision('lat').notNull(),
    lng: doublePrecision('lng').notNull(),
    rating: doublePrecision('rating').notNull(),
    openHours: text('open_hours').notNull(),
    isOpen: boolean('is_open').notNull(),
    priceBand: integer('price_band').notNull(),
  },
  (t) => [
    check('restaurants_price_band_check', sql`${t.priceBand} BETWEEN 1 AND 4`),
    check('restaurants_rating_check', sql`${t.rating} BETWEEN 0 AND 5`),
    index('restaurants_city_open_cuisine_idx').on(t.city, t.isOpen, t.cuisine),
  ],
);

export const dishes = pgTable(
  'dishes',
  {
    id: text('id').primaryKey(),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    name: text('name').notNull(),
    vegType: text('veg_type').notNull(),
    jainFriendly: boolean('jain_friendly').notNull(),
    spiceLevel: integer('spice_level').notNull(),
    allergens: textArray('allergens'),
    price: integer('price').notNull(),
    prepMinutes: integer('prep_minutes').notNull(),
    rating: doublePrecision('rating').notNull(),
  },
  (t) => [
    check('dishes_veg_type_check', sql`${t.vegType} IN ('veg', 'egg', 'nonveg')`),
    check('dishes_spice_level_check', sql`${t.spiceLevel} BETWEEN 0 AND 5`),
    check('dishes_price_check', sql`${t.price} > 0`),
    check('dishes_prep_minutes_check', sql`${t.prepMinutes} > 0`),
    check('dishes_rating_check', sql`${t.rating} BETWEEN 0 AND 5`),
    index('dishes_restaurant_idx').on(t.restaurantId),
  ],
);

export const carts = pgTable('carts', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .unique()
    .references(() => users.id, { onDelete: 'cascade' }),
  restaurantId: text('restaurant_id').references(() => restaurants.id),
  version: integer('version').notNull().default(0),
  updatedAt: tstz('updated_at').notNull().defaultNow(),
});

export const cartItems = pgTable(
  'cart_items',
  {
    cartId: text('cart_id')
      .notNull()
      .references(() => carts.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    quantity: integer('quantity').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.cartId, t.dishId] }),
    check('cart_items_quantity_check', sql`${t.quantity} BETWEEN 1 AND 50`),
  ],
);

export const confirmations = pgTable(
  'confirmations',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    cartHash: text('cart_hash').notNull(),
    /** The preview as shown: PreviewOrderOutput without confirmation_id. */
    snapshot: jsonb('snapshot').notNull(),
    total: integer('total').notNull(),
    highValue: boolean('high_value').notNull(),
    budgetExceeded: boolean('budget_exceeded').notNull(),
    createdAt: created(),
    challengedAt: tstz('challenged_at'),
    expiresAt: tstz('expires_at').notNull(),
    usedAt: tstz('used_at'),
    orderId: text('order_id').references((): AnyPgColumn => orders.id),
    /**
     * B4 group orders: the group safety stamp (group id, membership version and
     * members' profile versions) the preview was checked under. Null outside a
     * group. Place refuses the confirmation when the stamp no longer matches.
     */
    groupStamp: text('group_stamp'),
  },
  (t) => [
    check('confirmations_total_check', sql`${t.total} > 0`),
    index('confirmations_user_expires_idx').on(t.userId, t.expiresAt).where(sql`${t.usedAt} IS NULL`),
  ],
);

export const orders = pgTable(
  'orders',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    restaurantId: text('restaurant_id')
      .notNull()
      .references(() => restaurants.id),
    /** Frozen copy of the address at placing time. */
    deliveryAddress: jsonb('delivery_address').$type<Address>().notNull(),
    total: integer('total').notNull(),
    etaMinutes: integer('eta_minutes').notNull(),
    /** Prep and travel parts of the ETA, so the order can return {prep, travel, total}. */
    etaPrep: integer('eta_prep').notNull(),
    etaTravel: integer('eta_travel').notNull(),
    placedAt: tstz('placed_at').notNull(),
    schedule: jsonb('schedule').$type<OrderSchedule>().notNull(),
    cancelledAt: tstz('cancelled_at'),
    /** Unique: one confirmation can make at most one order. */
    confirmationId: text('confirmation_id')
      .notNull()
      .unique()
      .references((): AnyPgColumn => confirmations.id),
  },
  (t) => [
    check('orders_total_check', sql`${t.total} > 0`),
    index('orders_user_placed_idx').on(t.userId, t.placedAt.desc()),
  ],
);

export const orderItems = pgTable(
  'order_items',
  {
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    dishName: text('dish_name').notNull(),
    unitPrice: integer('unit_price').notNull(),
    quantity: integer('quantity').notNull(),
    vegType: text('veg_type').notNull(),
    jainFriendly: boolean('jain_friendly').notNull(),
    spiceLevel: integer('spice_level').notNull(),
    allergens: textArray('allergens'),
  },
  (t) => [
    primaryKey({ columns: [t.orderId, t.dishId] }),
    check('order_items_quantity_check', sql`${t.quantity} BETWEEN 1 AND 50`),
    check('order_items_unit_price_check', sql`${t.unitPrice} > 0`),
    check('order_items_spice_level_check', sql`${t.spiceLevel} BETWEEN 0 AND 5`),
    check('order_items_veg_type_check', sql`${t.vegType} IN ('veg', 'egg', 'nonveg')`),
  ],
);

export const orderEvents = pgTable(
  'order_events',
  {
    id: text('id').primaryKey(),
    orderId: text('order_id')
      .notNull()
      .references(() => orders.id, { onDelete: 'cascade' }),
    status: text('status').notNull(),
    createdAt: created(),
  },
  (t) => [
    unique('order_events_order_status_unique').on(t.orderId, t.status),
    check(
      'order_events_status_check',
      sql`${t.status} IN ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED')`,
    ),
  ],
);

export const conversations = pgTable(
  'conversations',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    state: jsonb('state').notNull(),
    createdAt: created(),
    updatedAt: tstz('updated_at').notNull().defaultNow(),
  },
  (t) => [index('conversations_user_idx').on(t.userId, t.updatedAt.desc())],
);

export const messages = pgTable(
  'messages',
  {
    id: text('id').primaryKey(),
    conversationId: text('conversation_id')
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    parts: jsonb('parts').notNull(),
    createdAt: created(),
  },
  (t) => [
    check('messages_role_check', sql`${t.role} IN ('user', 'assistant', 'tool', 'system')`),
    index('messages_conversation_idx').on(t.conversationId, t.createdAt),
  ],
);

/* ------------------------------ B4 group orders ----------------------------- */

/**
 * A shared cart opened by a host. The cart itself is the host's carts row;
 * the group adds members, attribution and the merged safety profile. The
 * join code is stored only as a SHA-256 hash, like tokens.
 */
export const groupOrders = pgTable(
  'group_orders',
  {
    id: text('id').primaryKey(),
    hostUserId: text('host_user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull().unique(),
    /** The restaurant the group orders from, set at creation from the host's cart. */
    restaurantId: text('restaurant_id').references(() => restaurants.id),
    status: text('status').notNull(),
    /** Bumped on every membership change; part of the safety stamp. */
    version: integer('version').notNull().default(0),
    createdAt: created(),
    /** The join code stops working after this; the group then ends at the next touch. */
    expiresAt: tstz('expires_at').notNull(),
    closedAt: tstz('closed_at'),
    orderId: text('order_id').references(() => orders.id),
  },
  (t) => [
    check('group_orders_status_check', sql`${t.status} IN ('open', 'closed', 'placed')`),
    uniqueIndex('group_orders_one_open_per_host').on(t.hostUserId).where(sql`${t.status} = 'open'`),
  ],
);

export const groupMembers = pgTable(
  'group_members',
  {
    id: text('id').primaryKey(),
    groupId: text('group_id')
      .notNull()
      .references(() => groupOrders.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    /** Derived from the email's local part; never the email itself. */
    displayName: text('display_name').notNull(),
    joinedAt: tstz('joined_at').notNull(),
    leftAt: tstz('left_at'),
    leftReason: text('left_reason'),
  },
  (t) => [
    check('group_members_role_check', sql`${t.role} IN ('host', 'guest')`),
    check(
      'group_members_left_reason_check',
      sql`${t.leftReason} IS NULL OR ${t.leftReason} IN ('left', 'removed', 'closed', 'placed', 'expired')`,
    ),
    unique('group_members_group_user_unique').on(t.groupId, t.userId),
    /** A user is in at most one live group, as host or guest. */
    uniqueIndex('group_members_one_live_group').on(t.userId).where(sql`${t.leftAt} IS NULL`),
  ],
);

/**
 * How much of each host cart line a guest added. The cart line holds the
 * total; whatever the guests' shares do not cover counts as the host's.
 */
export const groupCartShares = pgTable(
  'group_cart_shares',
  {
    groupId: text('group_id')
      .notNull()
      .references(() => groupOrders.id, { onDelete: 'cascade' }),
    dishId: text('dish_id')
      .notNull()
      .references(() => dishes.id),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    quantity: integer('quantity').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.dishId, t.userId] }),
    check('group_cart_shares_quantity_check', sql`${t.quantity} BETWEEN 1 AND 50`),
  ],
);
