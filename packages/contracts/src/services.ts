import type { Allergen, Diet } from './enums';
import type { City } from './constants';
import type {
  AuthContext,
  Dish,
  Eta,
  Address,
  Order,
  OrderStatusEvent,
  Profile,
  Restaurant,
  TokenInfo,
  User,
} from './entities';
import type { Result, Warning } from './errors';
import type {
  EvalTokenRequest,
  LoginRequest,
  NormalisedProfileInput,
  ProfileUpdate,
  SignupRequest,
} from './rest';
import type {
  AddToCartInput,
  CancelOrderInput,
  CancelOrderOutput,
  CartMutationOutput,
  GetMenuInput,
  GetMenuOutput,
  GetProfileOutput,
  PlaceOrderInput,
  PlaceOrderOutput,
  PreviewOrderOutput,
  SearchRestaurantsInput,
  SearchRestaurantsOutput,
  TrackOrderInput,
  TrackOrderOutput,
  UpdateCartInput,
  ViewCartOutput,
} from './tools';

// Service interfaces. MCP tools, REST routes and the agent call only these.
// Rules:
//  - Every method on user-owned data takes `userId` first and filters by it.
//    The id always comes from an authenticated token, never from input.
//  - Business failures are returned as Result errors, never thrown.
//  - Unknown ids and another user's ids give the same *_NOT_FOUND error.

export interface AuthService {
  /** Creates user + profile + session. */
  signup(input: SignupRequest): Promise<Result<{ user: User; profile: Profile; sessionToken: string }>>;
  /** INVALID_CREDENTIALS for unknown email and wrong password alike. */
  login(input: LoginRequest): Promise<Result<{ user: User; profile: Profile; sessionToken: string }>>;
  /** Revokes the session token. Unknown tokens are ignored. */
  logout(sessionToken: string): Promise<void>;
  /**
   * Resolve a plain token to its caller. UNAUTHORIZED when missing, unknown,
   * revoked, expired, or of a kind not in `kinds`. Updates last_used_at.
   */
  authenticate(token: string | null | undefined, kinds?: readonly AuthContext['kind'][]): Promise<Result<AuthContext>>;
  getUser(userId: string): Promise<Result<User>>;
  /**
   * MCP tokens for "connect your assistant". The plain token is returned once.
   * Without `expiresInMinutes` the token works until it is revoked.
   */
  createToken(userId: string, input: { label: string; expiresInMinutes?: number | null }): Promise<Result<{ token: string; info: TokenInfo }>>;
  listTokens(userId: string): Promise<Result<TokenInfo[]>>;
  /** TOKEN_NOT_FOUND for unknown ids and other users' tokens. */
  revokeToken(userId: string, tokenId: string): Promise<Result<void>>;
  /** LLD 4.1: always a new user, address at the city centre, token valid 7 days. */
  createEvalToken(input: EvalTokenRequest): Promise<Result<{ token: string; userId: string }>>;
  /** Short-lived token Genie uses to call our own /mcp as this user. */
  createInternalToken(userId: string): Promise<Result<{ token: string; expiresAt: string }>>;
}

export interface ProfileService {
  get(userId: string): Promise<Result<Profile>>;
  /** Normalises diet, city and allergen aliases. UNKNOWN_DIET / UNKNOWN_CITY on bad values. */
  update(userId: string, input: ProfileUpdate): Promise<Result<Profile>>;
  /** get_profile tool output. */
  summary(userId: string): Promise<Result<GetProfileOutput>>;
}

export interface NormalisedAllergens {
  allergens: Allergen[];
  custom: string[];
  warnings: Warning[];
}

/** Pure, synchronous safety rules (LLD 7). The only place they live. */
export interface GuardrailService {
  /** Synonyms to canonical allergens; unknown words become custom (LLD 7 table). */
  normaliseAllergens(input: readonly string[]): NormalisedAllergens;
  /** Diet alias to Diet, or null when unknown. Never guesses. */
  normaliseDiet(input: string): Diet | null;
  /** City alias to City, or null when unknown. */
  normaliseCity(input: string): City | null;
  /** Diet table only. */
  isDietAllowed(diet: Diet, dish: Pick<Dish, 'veg_type' | 'jain_friendly'>): boolean;
  /**
   * Diet, allergens (profile + extra, canonical and custom-by-name) and open
   * status. City is not checked here (see checkDeliveryArea). Success may
   * carry ALLERGEN_NOT_VERIFIABLE warnings.
   */
  assertDishAllowed(
    dish: Dish,
    restaurant: Restaurant,
    profile: Profile,
    extraAllergens?: readonly string[],
  ): Result<{ warnings: Warning[] }>;
  /** OUT_OF_DELIVERY_AREA when the restaurant is in another city than the address. */
  checkDeliveryArea(restaurant: Restaurant, address: Address): Result<void>;
  /** Human reasons for a blocked dish, e.g. ["Contains peanut"]. Empty when allowed. */
  blockedReasons(dish: Dish, restaurant: Restaurant, profile: Profile, extraAllergens?: readonly string[]): string[];
}

export interface CatalogService {
  search(userId: string, input: SearchRestaurantsInput): Promise<Result<SearchRestaurantsOutput>>;
  getMenu(userId: string, input: GetMenuInput): Promise<Result<GetMenuOutput>>;
  /** Trusted catalogue lookups (no user data). */
  getRestaurant(id: string): Restaurant | null;
  getDish(id: string): Dish | null;
  listRestaurants(): readonly Restaurant[];
  /** travel = ceil(haversineKm * 1.3 / 30 * 60); total = prep + travel (LLD 3). */
  eta(restaurant: Pick<Restaurant, 'lat' | 'lng'>, to: Pick<Address, 'lat' | 'lng'>, prepMinutes: number): Eta;
}

export interface CartService {
  get(userId: string): Promise<Result<ViewCartOutput>>;
  /** Adds to an existing line's quantity. Guards run here; city is a warning. */
  add(userId: string, input: AddToCartInput): Promise<Result<CartMutationOutput>>;
  /** Sets quantity; 0 removes. */
  update(userId: string, input: UpdateCartInput): Promise<Result<CartMutationOutput>>;
  clear(userId: string): Promise<Result<void>>;
}

export interface OrderService {
  preview(userId: string): Promise<Result<PreviewOrderOutput>>;
  /** LLD 6. HIGH_VALUE_CONFIRMATION_REQUIRED is returned after committing challenged_at. */
  place(userId: string, input: PlaceOrderInput): Promise<Result<PlaceOrderOutput>>;
  /** Default: the user's latest order. */
  track(userId: string, input: TrackOrderInput): Promise<Result<TrackOrderOutput>>;
  cancel(userId: string, input: CancelOrderInput): Promise<Result<CancelOrderOutput>>;
  /** Newest first. */
  list(userId: string): Promise<Result<Order[]>>;
}

export type OrderEventListener = (event: OrderStatusEvent) => void;

/** In-process bus fed by the one-second ticker; SSE subscribes per user. */
export interface OrderEventBus {
  publish(event: OrderStatusEvent): void;
  /** Only events for this user's orders (and this order, when given). Returns unsubscribe. */
  subscribe(userId: string, listener: OrderEventListener, orderId?: string): () => void;
}

/** Started by main.ts after the server listens, stopped on shutdown. */
export interface BackgroundTask {
  name: string;
  start(): void;
  stop(): Promise<void> | void;
}

export interface Services {
  auth: AuthService;
  profile: ProfileService;
  guardrails: GuardrailService;
  catalog: CatalogService;
  cart: CartService;
  orders: OrderService;
  orderEvents: OrderEventBus;
  tasks: BackgroundTask[];
}

export type { NormalisedProfileInput };
