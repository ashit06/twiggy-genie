import { z } from 'zod';
import { CitySchema, DietSchema } from './enums';
import { BudgetSchema, CartSchema, OrderSchema, ProfileSchema, TokenInfoSchema, UserSchema } from './entities';
import { WarningSchema } from './errors';
import {
  CartMutationOutputSchema,
  GetMenuOutputSchema,
  PreviewOrderOutputSchema,
  SearchRestaurantsOutputSchema,
  TrackOrderOutputSchema,
  UpdateCartInputSchema,
} from './tools';

// REST bodies (LLD 4). Errors use ErrorBodySchema from errors.ts with the
// status in HTTP_STATUS.

/* ---------------------------------- auth ---------------------------------- */

/**
 * Sign-up creates the user and a complete profile in one step, so every user
 * always has a diet. Diet and city aliases (LLD 4.1) are accepted here too.
 */
export const SignupRequestSchema = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email()),
  password: z.string().min(8).max(200),
  diet: z.string().min(1).describe('Diet or alias, e.g. "veg", "non-veg", "jain", "eggetarian"'),
  allergens: z.array(z.string()).default([]),
  city: z.string().optional().describe('City or alias. Defaults to Bengaluru.'),
  budget: BudgetSchema.nullable().optional(),
  address_text: z.string().max(300).optional(),
});
export type SignupRequest = z.infer<typeof SignupRequestSchema>;

export const LoginRequestSchema = z.object({
  email: z.string().trim().toLowerCase(),
  password: z.string(),
});
export type LoginRequest = z.infer<typeof LoginRequestSchema>;

/** Returned by signup and login. The session token travels only in the httpOnly cookie. */
export const AuthResponseSchema = z.object({ user: UserSchema, profile: ProfileSchema });
export type AuthResponse = z.infer<typeof AuthResponseSchema>;

/* --------------------------------- profile -------------------------------- */

export const ProfileResponseSchema = z.object({ profile: ProfileSchema });
export type ProfileResponse = z.infer<typeof ProfileResponseSchema>;

/** Every field optional; omitted fields stay as they are. City moves the address to the city centre unless address_text, lat and lng say otherwise. */
export const ProfileUpdateSchema = z.object({
  diet: z.string().min(1).optional(),
  allergens: z.array(z.string()).optional(),
  budget: BudgetSchema.nullable().optional(),
  city: z.string().optional(),
  address_text: z.string().max(300).optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
});
export type ProfileUpdate = z.infer<typeof ProfileUpdateSchema>;

/* --------------------------------- tokens --------------------------------- */

/** Longest expiry a user may pick: one leap year. */
export const MAX_TOKEN_TTL_MIN = 366 * 24 * 60;

export const CreateTokenRequestSchema = z.object({
  label: z.string().min(1).max(100).default('MCP client'),
  /** Minutes until the token stops working. Missing or null: it never expires. */
  expires_in_minutes: z.number().int().min(1).max(MAX_TOKEN_TTL_MIN).nullable().default(null),
});
export type CreateTokenRequest = z.infer<typeof CreateTokenRequestSchema>;

export const CreateTokenResponseSchema = z.object({
  /** Plain token, shown once. */
  token: z.string(),
  info: TokenInfoSchema,
});
export type CreateTokenResponse = z.infer<typeof CreateTokenResponseSchema>;

export const TokenListResponseSchema = z.object({ tokens: z.array(TokenInfoSchema) });
export type TokenListResponse = z.infer<typeof TokenListResponseSchema>;

/** DELETE /api/tokens with this body (or /api/tokens/:id). */
export const RevokeTokenRequestSchema = z.object({ id: z.string() });
export type RevokeTokenRequest = z.infer<typeof RevokeTokenRequestSchema>;

/* ------------------------------- eval token ------------------------------- */

/**
 * LLD 4.1. Raw strings: the auth module normalises aliases, ignoring case and extra
 * spaces. Unknown diet or city -> 400. Missing allergens -> [], city ->
 * Bengaluru, budget -> null.
 */
export const EvalTokenRequestSchema = z.object({
  diet: z.string(),
  allergens: z.array(z.string()).nullable().optional(),
  city: z.string().nullable().optional(),
  /** Whole rupees above 0, like signup and the profiles CHECK. 0 or 299.5 -> 400 VALIDATION_ERROR. */
  budget: BudgetSchema.nullable().optional(),
});
export type EvalTokenRequest = z.infer<typeof EvalTokenRequestSchema>;

export const EvalTokenResponseSchema = z.object({ token: z.string().startsWith('twg_') });
export type EvalTokenResponse = z.infer<typeof EvalTokenResponseSchema>;

/** Normalised eval-token input, after aliases. */
export const NormalisedProfileInputSchema = z.object({
  diet: DietSchema,
  allergens: z.array(z.string()),
  city: CitySchema,
  budget: BudgetSchema.nullable(),
});
export type NormalisedProfileInput = z.infer<typeof NormalisedProfileInputSchema>;

/* -------------------------------- commerce -------------------------------- */

/** GET /api/restaurants takes search_restaurants input as query params (aliases and numeric strings allowed). */
export const RestaurantsResponseSchema = SearchRestaurantsOutputSchema;
export const MenuResponseSchema = GetMenuOutputSchema;

export const CartResponseSchema = z.object({ cart: CartSchema, warnings: z.array(WarningSchema) });
export type CartResponse = z.infer<typeof CartResponseSchema>;

/** PATCH /api/cart/items: sets a line's quantity (0 removes), same as update_cart. */
export const PatchCartItemsRequestSchema = UpdateCartInputSchema;
export type PatchCartItemsRequest = z.infer<typeof PatchCartItemsRequestSchema>;
export const PatchCartItemsResponseSchema = CartMutationOutputSchema;

/* --------------------------------- orders --------------------------------- */

export const OrdersListResponseSchema = z.object({ orders: z.array(OrderSchema) });
export type OrdersListResponse = z.infer<typeof OrdersListResponseSchema>;

/** GET /api/orders/:id returns the same shape as track_order. */
export const OrderDetailResponseSchema = TrackOrderOutputSchema;
export type OrderDetailResponse = z.infer<typeof OrderDetailResponseSchema>;

/**
 * GET /api/orders/:id/events is Server-Sent Events. Each `data:` line is
 * OrderDetailResponse JSON with event name `status`. The current state is sent
 * first, then one event per change.
 */
export const ORDER_SSE_EVENT = 'status';

/* ---------------------------------- chat ---------------------------------- */

export const ChatRequestSchema = z.object({
  /** Omit to start a new conversation. */
  conversation_id: z.string().optional(),
  message: z.string().min(1).max(4000),
});
export type ChatRequest = z.infer<typeof ChatRequestSchema>;

/** The confirm button. Same code path as a typed "yes" (LLD 8.2), bound to the card's id. */
export const ChatConfirmRequestSchema = z.object({
  conversation_id: z.string(),
  confirmation_id: z.string(),
  /**
   * Which card the button belongs to. Both cards of an order above the
   * high-value limit carry the same confirmation_id, so a click on the first
   * card can never count as consent to the second. Omitted means 'first'.
   */
  stage: z.enum(['first', 'second']).default('first'),
});
export type ChatConfirmRequest = z.infer<typeof ChatConfirmRequestSchema>;

/** Preview card payload, used by the chat stream. */
export const PreviewCardSchema = PreviewOrderOutputSchema;

/* --------------------------------- health --------------------------------- */

export const HealthResponseSchema = z.object({ ok: z.literal(true) });
export const ReadyResponseSchema = z.object({
  ok: z.boolean(),
  restaurants: z.number().int().nullable(),
  reason: z.string().nullable(),
});
export type ReadyResponse = z.infer<typeof ReadyResponseSchema>;
