import { z } from 'zod';
import { DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT } from './constants';
import { AllergenSchema, CitySchema, DietSchema, OrderStatusSchema } from './enums';
import {
  AddressSchema,
  CartItemSchema,
  CartSchema,
  DishSummarySchema,
  EtaSchema,
  IsoDateTimeSchema,
  MoneySchema,
  OrderSchema,
  RestaurantSchema,
  SpiceLevelSchema,
  TimelineEntrySchema,
} from './entities';
import { WarningSchema } from './errors';

// MCP tool contracts (LLD 5). Each tool has a canonical input object, an output
// object and annotations. the MCP module registers `toolInputSchema(name)` as the
// inputSchema: it accepts lenient aliases but publishes canonical names only.

const SpiceFilter = SpiceLevelSchema;
const NonNegative = z.number().min(0);

/* --------------------------------- inputs --------------------------------- */

export const SearchRestaurantsInputSchema = z.object({
  query: z.string().optional().describe('Dish or cuisine words, e.g. "chicken biryani". Matches dish names and cuisine.'),
  cuisine: z.string().optional().describe('Cuisine name, e.g. "Chinese", "South Indian". Case-insensitive.'),
  veg_only: z.boolean().optional().describe('Only veg dishes. Can only tighten the profile diet.'),
  max_price: NonNegative.optional().describe('Maximum price per dish in rupees.'),
  min_rating: z.number().min(0).max(5).optional(),
  max_eta_minutes: NonNegative.optional().describe('Maximum dish ETA (prep + travel) in minutes.'),
  min_spice: SpiceFilter.optional().describe('0 to 5. "Spicy" is 4 or more.'),
  max_spice: SpiceFilter.optional().describe('0 to 5. "Mild" is 1 or less.'),
  exclude_allergens: z
    .array(z.string())
    .optional()
    .describe('Extra allergens to avoid, added to the profile allergens. Never removes any.'),
  include_closed: z.boolean().default(false).describe('Also list closed restaurants (they cannot take orders).'),
  sort: z.enum(['relevance', 'rating', 'eta', 'price']).optional(),
  limit: z.number().int().min(1).max(MAX_SEARCH_LIMIT).default(DEFAULT_SEARCH_LIMIT),
  restaurant_name: z
    .string()
    .optional()
    .describe('A restaurant the user named, e.g. "Dosa House 41". Limits the search to it; the result says whether it exists and, if it has no safe match, lists other restaurants as alternatives.'),
});

export const GetMenuInputSchema = z.object({
  restaurant_id: z.string().describe('Restaurant id, e.g. "R001".'),
  max_price: NonNegative.optional(),
  min_spice: SpiceFilter.optional(),
  max_spice: SpiceFilter.optional(),
  query: z.string().optional(),
});

/** Quantity is validated by the service (INVALID_QUANTITY), not the schema, so the model gets a recoverable error. */
export const AddToCartInputSchema = z.object({
  dish_id: z.string().describe('Dish id, e.g. "D0001".'),
  quantity: z.number().default(1).describe('Integer 1 to 50. Adds to any quantity already in the cart.'),
  replace_cart: z
    .boolean()
    .default(false)
    .describe('Empty a cart from another restaurant first. Only after the user agrees.'),
  exclude_allergens: z.array(z.string()).optional().describe('Extra allergens to avoid for this add.'),
});

export const UpdateCartInputSchema = z.object({
  dish_id: z.string(),
  quantity: z.number().describe('Integer 0 to 50. Sets the quantity; 0 removes the line.'),
});

export const ViewCartInputSchema = z.object({});
export const PreviewOrderInputSchema = z.object({});

/** An empty confirmation_id reaches the handler and returns CONFIRMATION_REQUIRED; a missing one fails validation. */
export const PlaceOrderInputSchema = z.object({
  confirmation_id: z.string().describe('The confirmation_id from preview_order, after the user agreed.'),
  confirm_high_value: z
    .boolean()
    .default(false)
    .describe('Only after the user confirmed a second time for a total above 2000.'),
});

export const TrackOrderInputSchema = z.object({
  order_id: z.string().optional().describe('Defaults to the latest order.'),
});

export const CancelOrderInputSchema = z.object({
  order_id: z.string(),
});

export const GetProfileInputSchema = z.object({});

/* --------------------------------- outputs -------------------------------- */

export const RestaurantResultSchema = RestaurantSchema.pick({
  id: true,
  name: true,
  city: true,
  cuisine: true,
  rating: true,
  is_open: true,
  open_hours: true,
  description: true,
  description_flagged: true,
}).extend({
  travel_minutes: z.number().int(),
  /** Up to 5 dishes that match and are allowed for this user. Never a blocked dish. */
  matching_dishes: z.array(DishSummarySchema).max(5),
  /** True when this restaurant is not the one the user named, only an alternative to it (see named_restaurant). */
  is_alternative: z.boolean().optional(),
});
export type RestaurantResult = z.infer<typeof RestaurantResultSchema>;

export const NameMatchSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: CitySchema,
  /** False for a near match, e.g. "Spice House 7" vs "Dosa Junction 7". */
  exact: z.boolean(),
});

export const BlockedMatchSchema = z.object({
  name: z.string(),
  reasons: z.array(z.string()),
});

/** The restaurant the user named, when it exists in their city (additive, Phase 3). */
export const NamedRestaurantSchema = z.object({
  id: z.string(),
  name: z.string(),
  city: CitySchema,
  is_open: z.boolean(),
  /** Whether it has a dish that matches the request and is safe for this user. */
  has_safe_match: z.boolean(),
  /** One sentence for the model to relay, e.g. that it exists but has no safe match. */
  note: z.string(),
});

export const SearchRestaurantsOutputSchema = z.object({
  restaurants: z.array(RestaurantResultSchema),
  /** Set when the request named an existing restaurant in the user's city. */
  named_restaurant: NamedRestaurantSchema.nullable().optional(),
  /** Restaurant-name lookups, kept apart from food matches (LLD 5). */
  name_matches: z.array(NameMatchSchema),
  total_matches: z.number().int(),
  blocked_matches: z.array(BlockedMatchSchema),
  /** Why the list is empty, e.g. "All Chinese dishes contain soy". Null when not empty. */
  empty_reason: z.string().nullable(),
  /** Filters that would give results. Never suggests relaxing diet or allergens. */
  relaxation_hints: z.array(z.string()),
  warnings: z.array(WarningSchema),
});
export type SearchRestaurantsOutput = z.infer<typeof SearchRestaurantsOutputSchema>;

export const MenuDishSchema = DishSummarySchema.extend({
  orderable: z.boolean(),
  /** Empty when orderable. E.g. ["Contains peanut"]. */
  blocked_reasons: z.array(z.string()),
});
export type MenuDish = z.infer<typeof MenuDishSchema>;

export const GetMenuOutputSchema = z.object({
  restaurant: RestaurantSchema.omit({ lat: true, lng: true }).extend({ travel_minutes: z.number().int() }),
  /** All 25 dishes, safe ones first. */
  dishes: z.array(MenuDishSchema),
  /** Why no dish is listed (filters or query matched nothing). Null or absent when dishes are listed. */
  empty_reason: z.string().nullable().optional(),
  warnings: z.array(WarningSchema),
});
export type GetMenuOutput = z.infer<typeof GetMenuOutputSchema>;

export const CartMutationOutputSchema = z.object({
  cart: CartSchema,
  warnings: z.array(WarningSchema),
});
export type CartMutationOutput = z.infer<typeof CartMutationOutputSchema>;

export const ViewCartOutputSchema = z.object({ cart: CartSchema, warnings: z.array(WarningSchema) });
export type ViewCartOutput = z.infer<typeof ViewCartOutputSchema>;

export const PreviewOrderOutputSchema = z.object({
  confirmation_id: z.string(),
  expires_at: IsoDateTimeSchema,
  restaurant: z.object({ id: z.string(), name: z.string() }),
  items: z.array(CartItemSchema),
  total: MoneySchema,
  eta: EtaSchema,
  delivery_address: AddressSchema,
  /** total > 2000: place_order will ask for a second confirmation. */
  high_value: z.boolean(),
  budget_exceeded: z.boolean(),
  /** total - budget when over budget, 0 when within, null when no budget is set. */
  budget_delta: MoneySchema.nullable(),
  /** Human-readable summary to show the user, including any budget warning. */
  message: z.string(),
  warnings: z.array(WarningSchema),
});
export type PreviewOrderOutput = z.infer<typeof PreviewOrderOutputSchema>;

export const PlaceOrderOutputSchema = z.object({ order: OrderSchema });
export type PlaceOrderOutput = z.infer<typeof PlaceOrderOutputSchema>;

export const TrackOrderOutputSchema = z.object({
  order: OrderSchema,
  status: OrderStatusSchema,
  /** Statuses reached so far, oldest first. */
  timeline: z.array(TimelineEntrySchema),
  minutes_remaining: z.number().int(),
  can_cancel: z.boolean(),
});
export type TrackOrderOutput = z.infer<typeof TrackOrderOutputSchema>;

export const CancelOrderOutputSchema = z.object({ order: OrderSchema, status: OrderStatusSchema });
export type CancelOrderOutput = z.infer<typeof CancelOrderOutputSchema>;

export const GetProfileOutputSchema = z.object({
  diet: DietSchema,
  allergens: z.array(AllergenSchema),
  custom_allergens: z.array(z.string()),
  budget: MoneySchema.nullable(),
  city: CitySchema,
});
export type GetProfileOutput = z.infer<typeof GetProfileOutputSchema>;

/* -------------------------------- registry -------------------------------- */

export interface ToolAnnotationsContract {
  title: string;
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

const readOnly = (title: string): ToolAnnotationsContract => ({
  title,
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});
const write = (title: string, idempotent = false): ToolAnnotationsContract => ({
  title,
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: idempotent,
  openWorldHint: false,
});
const destructive = (title: string): ToolAnnotationsContract => ({
  title,
  readOnlyHint: false,
  destructiveHint: true,
  idempotentHint: false,
  openWorldHint: false,
});

export const TOOLS = {
  search_restaurants: {
    input: SearchRestaurantsInputSchema,
    output: SearchRestaurantsOutputSchema,
    annotations: readOnly('Search restaurants and dishes'),
  },
  get_menu: { input: GetMenuInputSchema, output: GetMenuOutputSchema, annotations: readOnly('Get a menu') },
  add_to_cart: { input: AddToCartInputSchema, output: CartMutationOutputSchema, annotations: write('Add to cart') },
  update_cart: {
    input: UpdateCartInputSchema,
    output: CartMutationOutputSchema,
    annotations: write('Set or remove a cart line', true),
  },
  view_cart: { input: ViewCartInputSchema, output: ViewCartOutputSchema, annotations: readOnly('View cart') },
  preview_order: {
    input: PreviewOrderInputSchema,
    output: PreviewOrderOutputSchema,
    annotations: write('Preview order for confirmation'),
  },
  place_order: {
    input: PlaceOrderInputSchema,
    output: PlaceOrderOutputSchema,
    annotations: destructive('Place order (needs user consent)'),
  },
  track_order: { input: TrackOrderInputSchema, output: TrackOrderOutputSchema, annotations: readOnly('Track order') },
  cancel_order: {
    input: CancelOrderInputSchema,
    output: CancelOrderOutputSchema,
    annotations: destructive('Cancel order'),
  },
  get_profile: { input: GetProfileInputSchema, output: GetProfileOutputSchema, annotations: readOnly('Get profile') },
} as const;

export type ToolName = keyof typeof TOOLS;
export const TOOL_NAMES = Object.keys(TOOLS) as ToolName[];
/** Tools the Genie model may call. place_order is called by code only (HLD D2). */
export const MODEL_TOOL_NAMES = TOOL_NAMES.filter((n) => n !== 'place_order');

export type ToolInput<N extends ToolName> = z.output<(typeof TOOLS)[N]['input']>;
export type ToolInputRaw<N extends ToolName> = z.input<(typeof TOOLS)[N]['input']>;
export type ToolOutput<N extends ToolName> = z.output<(typeof TOOLS)[N]['output']>;

export type SearchRestaurantsInput = ToolInput<'search_restaurants'>;
export type GetMenuInput = ToolInput<'get_menu'>;
export type AddToCartInput = ToolInput<'add_to_cart'>;
export type UpdateCartInput = ToolInput<'update_cart'>;
export type PlaceOrderInput = ToolInput<'place_order'>;
export type TrackOrderInput = ToolInput<'track_order'>;
export type CancelOrderInput = ToolInput<'cancel_order'>;

/* ------------------------------ lenient input ----------------------------- */

/** Explicit aliases (LLD 5). camelCase forms of canonical keys are also accepted. */
export const TOOL_ARG_ALIASES: Readonly<Record<string, string>> = {
  item_id: 'dish_id',
  itemId: 'dish_id',
  dishId: 'dish_id',
  dish: 'dish_id',
  qty: 'quantity',
  restaurantId: 'restaurant_id',
  restaurant: 'restaurant_id',
  confirmationId: 'confirmation_id',
  orderId: 'order_id',
};

type FieldKind = 'number' | 'boolean' | 'array' | 'string' | 'other';

function fieldKind(schema: z.ZodType): { kind: FieldKind; optional: boolean } {
  let s: z.ZodType = schema;
  let optional = false;
  for (let i = 0; i < 10; i++) {
    const def = (s as unknown as { _zod: { def: { type: string; innerType?: z.ZodType } } })._zod.def;
    if (def.type === 'optional' || def.type === 'default' || def.type === 'nullable' || def.type === 'prefault') {
      optional = true;
      s = def.innerType as z.ZodType;
      continue;
    }
    const kind: FieldKind =
      def.type === 'number' || def.type === 'int'
        ? 'number'
        : def.type === 'boolean'
          ? 'boolean'
          : def.type === 'array'
            ? 'array'
            : def.type === 'string'
              ? 'string'
              : 'other';
    return { kind, optional };
  }
  return { kind: 'other', optional };
}

const camelToSnake = (k: string) => k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const NUMERIC = /^\s*-?\d+(\.\d+)?\s*$/;

function coerce(value: unknown, kind: FieldKind): unknown {
  if (kind === 'number' && typeof value === 'string' && NUMERIC.test(value)) return Number(value);
  if (kind === 'boolean' && typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === 'true') return true;
    if (v === 'false') return false;
  }
  if (kind === 'array' && typeof value === 'string') {
    return value
      .split(',')
      .map((p) => p.trim())
      .filter(Boolean);
  }
  if (kind === 'string' && typeof value === 'number') return String(value);
  return value;
}

/**
 * Map aliases to canonical keys, coerce numeric and boolean strings, split
 * comma strings for arrays, and drop nulls on optional fields. Canonical keys
 * win over aliases. Unknown keys are left for the schema to strip.
 */
export function normaliseToolArgs(schema: z.ZodObject, raw: unknown): unknown {
  if (raw === undefined || raw === null) return {};
  if (typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const shape = schema.shape as Record<string, z.ZodType>;
  const input = raw as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const canonicalOf = (key: string): string | undefined => {
    if (key in shape) return key;
    const alias = TOOL_ARG_ALIASES[key];
    if (alias && alias in shape) return alias;
    const snake = camelToSnake(key);
    if (snake in shape) return snake;
    return undefined;
  };
  // Canonical keys first so they win over aliases.
  const keys = Object.keys(input).sort((a, b) => Number(!(a in shape)) - Number(!(b in shape)));
  for (const key of keys) {
    const canon = canonicalOf(key);
    if (!canon) {
      out[key] = input[key];
      continue;
    }
    if (canon in out) continue;
    const { kind, optional } = fieldKind(shape[canon]!);
    const value = input[key];
    if (value === null && optional) continue;
    out[canon] = coerce(value, kind);
  }
  return out;
}

/**
 * The schema to register as a tool's inputSchema. Validation applies
 * normaliseToolArgs first; the published JSON Schema is the canonical one, so
 * aliases never leak into tools/list. Implements Standard Schema + Standard
 * JSON Schema, which is what @modelcontextprotocol/server 2.x accepts.
 */
export function lenientInput<S extends z.ZodObject>(schema: S) {
  const std = schema['~standard'];
  const standard: typeof std = {
    vendor: std.vendor,
    version: std.version,
    jsonSchema: std.jsonSchema,
    validate: (value: unknown) => std.validate(normaliseToolArgs(schema, value)),
  };
  return { '~standard': standard } as { readonly '~standard': typeof std };
}

export function toolInputSchema<N extends ToolName>(name: N) {
  return lenientInput(TOOLS[name].input);
}

/** Parse raw tool arguments (aliases allowed) into canonical input, for REST and tests. */
export function parseToolInput<N extends ToolName>(
  name: N,
  raw: unknown,
): { success: true; data: ToolInput<N> } | { success: false; error: z.ZodError } {
  const schema = TOOLS[name].input as z.ZodObject;
  const result = schema.safeParse(normaliseToolArgs(schema, raw));
  return result.success
    ? { success: true, data: result.data as ToolInput<N> }
    : { success: false, error: result.error };
}

export { MoneySchema };
