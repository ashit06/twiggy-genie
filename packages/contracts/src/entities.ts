import { z } from 'zod';
import {
  AllergenSchema,
  CitySchema,
  DietSchema,
  OrderStatusSchema,
  TokenKindSchema,
  VegTypeSchema,
} from './enums';
import { isSafeDescription } from './descriptions';

// Shared shapes used by tools, REST and services. Field names are snake_case
// on the wire, matching the dataset and LLD 5. Money is integer rupees; times
// are ISO 8601 strings on the wire.

export const IsoDateTimeSchema = z.string().describe('ISO 8601 timestamp');
export const MoneySchema = z.number().int().describe('Integer rupees');
/** A profile budget: whole rupees, above 0 (profiles CHECK budget > 0). Null means no budget. */
export const BudgetSchema = MoneySchema.positive().describe('Budget in whole rupees, greater than 0');
export const SpiceLevelSchema = z.number().int().min(0).max(5);

/**
 * A restaurant as every API sees it. `description` is always the rebuilt safe
 * text "{cuisine} restaurant in {city}." (LLD 7). The raw dataset description
 * never appears in this type.
 */
export const RestaurantSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: CitySchema,
  cuisine: z.string(),
  /** Only ever safeDescription(cuisine, city); raw dataset text fails validation (LLD 7). */
  description: z.string().refine(isSafeDescription, {
    message: 'description must be the rebuilt "{cuisine} restaurant in {city}." text, never the raw dataset description',
  }),
  /** True when the raw description differed from the standard template (8 in the dataset). UI may show "Description hidden". */
  description_flagged: z.boolean(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number(),
  /** Display only. `is_open` decides whether orders are accepted. */
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});
export type Restaurant = z.infer<typeof RestaurantSchema>;

export const DishSchema = z.object({
  id: z.string(),
  restaurant_id: z.string(),
  name: z.string(),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: SpiceLevelSchema,
  allergens: z.array(AllergenSchema),
  price: MoneySchema,
  prep_minutes: z.number().int(),
  rating: z.number(),
});
export type Dish = z.infer<typeof DishSchema>;

/** Always returned as all three parts (LLD 3). */
export const EtaSchema = z.object({
  prep: z.number().int(),
  travel: z.number().int(),
  total: z.number().int(),
});
export type Eta = z.infer<typeof EtaSchema>;

export const AddressSchema = z.object({
  text: z.string(),
  city: CitySchema,
  lat: z.number(),
  lng: z.number(),
});
export type Address = z.infer<typeof AddressSchema>;

export const ProfileSchema = z.object({
  user_id: z.string(),
  diet: DietSchema,
  /** Canonical allergens after normalising synonyms. */
  allergens: z.array(AllergenSchema),
  /** Unknown allergens (e.g. "fish"), matched against dish names only. */
  custom_allergens: z.array(z.string()),
  /** Null means no budget check. Over budget warns, never blocks. */
  budget: BudgetSchema.nullable(),
  address: AddressSchema,
  updated_at: IsoDateTimeSchema,
});
export type Profile = z.infer<typeof ProfileSchema>;

export const UserSchema = z.object({
  id: z.string(),
  email: z.string().nullable(),
  is_eval: z.boolean(),
  created_at: IsoDateTimeSchema,
});
export type User = z.infer<typeof UserSchema>;

/** Token metadata. The plain token is shown once at creation and never stored. */
export const TokenInfoSchema = z.object({
  id: z.string(),
  kind: TokenKindSchema,
  label: z.string().nullable(),
  created_at: IsoDateTimeSchema,
  expires_at: IsoDateTimeSchema.nullable(),
  revoked_at: IsoDateTimeSchema.nullable(),
  last_used_at: IsoDateTimeSchema.nullable(),
});
export type TokenInfo = z.infer<typeof TokenInfoSchema>;

/** Who is calling. Always derived from a token, never from request input. */
export const AuthContextSchema = z.object({
  userId: z.string(),
  tokenId: z.string(),
  kind: TokenKindSchema,
  isEval: z.boolean(),
});
export type AuthContext = z.infer<typeof AuthContextSchema>;

export const DishSummarySchema = DishSchema.omit({ restaurant_id: true }).extend({
  /** Dish ETA for this user: prep + travel. */
  eta: EtaSchema,
});
export type DishSummary = z.infer<typeof DishSummarySchema>;

export const CartItemSchema = z.object({
  dish_id: z.string(),
  name: z.string(),
  unit_price: MoneySchema,
  quantity: z.number().int().min(1).max(50),
  line_total: MoneySchema,
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: SpiceLevelSchema,
  allergens: z.array(AllergenSchema),
  prep_minutes: z.number().int(),
});
export type CartItem = z.infer<typeof CartItemSchema>;

export const RestaurantRefSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: CitySchema,
  is_open: z.boolean(),
});
export type RestaurantRef = z.infer<typeof RestaurantRefSchema>;

export const CartSchema = z.object({
  /** Null when the cart is empty. */
  restaurant: RestaurantRefSchema.nullable(),
  items: z.array(CartItemSchema),
  total: MoneySchema,
  /** Cart ETA = max(prep) + travel. Null when empty. */
  eta: EtaSchema.nullable(),
  /** Bumped on every change. */
  version: z.number().int(),
});
export type Cart = z.infer<typeof CartSchema>;

export const OrderItemSchema = z.object({
  dish_id: z.string(),
  dish_name: z.string(),
  unit_price: MoneySchema,
  quantity: z.number().int(),
  veg_type: VegTypeSchema,
  jain_friendly: z.boolean(),
  spice_level: SpiceLevelSchema,
  allergens: z.array(AllergenSchema),
});
export type OrderItem = z.infer<typeof OrderItemSchema>;

/** One order as every API sees it. Items and address are frozen copies. */
export const OrderSchema = z.object({
  id: z.string(),
  restaurant: z.object({ id: z.string(), name: z.string() }),
  status: OrderStatusSchema,
  items: z.array(OrderItemSchema),
  total: MoneySchema,
  eta: EtaSchema,
  delivery_address: AddressSchema,
  placed_at: IsoDateTimeSchema,
  cancelled_at: IsoDateTimeSchema.nullable(),
});
export type Order = z.infer<typeof OrderSchema>;

export const TimelineEntrySchema = z.object({
  status: OrderStatusSchema,
  at: IsoDateTimeSchema,
});
export type TimelineEntry = z.infer<typeof TimelineEntrySchema>;

/** Stored with each order; statusAt(order, now) is a pure function of it (LLD 6). */
export const OrderScheduleSchema = z.object({
  /** Absolute time each status starts. PLACED equals placed_at. */
  PLACED: IsoDateTimeSchema,
  ACCEPTED: IsoDateTimeSchema,
  PREPARING: IsoDateTimeSchema,
  OUT_FOR_DELIVERY: IsoDateTimeSchema,
  DELIVERED: IsoDateTimeSchema,
});
export type OrderSchedule = z.infer<typeof OrderScheduleSchema>;

/** Emitted on the in-process order event bus and sent over SSE. */
export const OrderStatusEventSchema = z.object({
  order_id: z.string(),
  user_id: z.string(),
  status: OrderStatusSchema,
  at: IsoDateTimeSchema,
  minutes_remaining: z.number().int(),
  can_cancel: z.boolean(),
});
export type OrderStatusEvent = z.infer<typeof OrderStatusEventSchema>;
