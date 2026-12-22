# Low-level design

Source of truth for code. Shapes here become `packages/contracts` in Phase 0.

## 1. Repository layout

```
packages/contracts/   zod schemas, error codes, constants, service interfaces
packages/db/          Drizzle schema, migrations, seed, PGlite test helper
packages/domain/src/
  auth/  profile/  guardrails/      lane A
  catalog/  cart/                   lane B
  orders/                           lane C
apps/server/src/
  app.ts  main.ts  container.ts     Phase 0, then integrator
  routes/auth/  routes/eval/        lane A
  routes/commerce/                  lane B
  routes/orders/                    lane C
  mcp/                              lane D
  agent/  routes/chat/              lane E
apps/web/                           lane F
evals/                              lane G
tests/traps/                        lane G
data/                               dataset copy, unchanged
Dockerfile, .github/, README.md, ARCHITECTURE.md   lane H
```

## 2. Database

Money is integer rupees. Times are `timestamptz`.

| Table | Columns | Notes |
|---|---|---|
| users | id, email (unique, nullable), password_hash (nullable), is_eval, created_at | Eval users have no login |
| profiles | user_id PK, diet, allergens text[], custom_allergens text[], budget int null, address_text, city, lat, lng, updated_at | |
| tokens | id, user_id, token_hash (unique), kind `session\|mcp\|eval\|internal`, label, expires_at, revoked_at, last_used_at | Plain token shown once |
| restaurants | dataset fields, `description_raw`, `description_safe`, `description_flagged` | Raw kept for audit only |
| dishes | dataset fields; index on restaurant_id | spice_level 0 to 5 |
| carts | id, user_id (unique), restaurant_id null, version int, updated_at | One active cart |
| cart_items | cart_id, dish_id, quantity 1 to 50; PK (cart_id, dish_id) | |
| confirmations | id, user_id, cart_hash, snapshot jsonb, total, high_value bool, budget_exceeded bool, challenged_at, expires_at, used_at, order_id | See section 6 |
| orders | id, user_id, restaurant_id, delivery_address jsonb, total, eta_minutes, placed_at, schedule jsonb, cancelled_at, confirmation_id (unique) | Address is a frozen copy. Unique column blocks double orders |
| order_items | order_id, dish_id, dish_name, unit_price, quantity, veg_type, jain_friendly, spice_level, allergens text[]; PK (order_id, dish_id) | Frozen copy, so history survives menu changes. Feeds G2 |
| order_events | id, order_id, status, created_at; unique (order_id, status) | Timeline; missing rows are filled in when status is computed |
| conversations | id, user_id, state jsonb, updated_at | Agent state, section 8 |
| messages | id, conversation_id, role, parts jsonb, created_at | |

**Constraints:** `spice_level BETWEEN 0 AND 5`, `price_band BETWEEN 1 AND 4`, `rating BETWEEN 0 AND 5`, `price > 0`, `quantity BETWEEN 1 AND 50`, and foreign keys on every id column.

**Indexes:** restaurants (city, is_open, cuisine); dishes (restaurant_id); orders (user_id, placed_at desc); confirmations (user_id, expires_at) where `used_at` is null.

**Seed:** loads the JSON, checks it equals the CSV, and is safe to run twice. It can also create an optional demo account with two past delivered orders, so "your usual" works in a live demo. Its password comes from an env var.

Every query on a user-owned table takes `userId` and filters by it. No repository method omits it.

## 3. Constants

```ts
CONFIRMATION_TTL_MIN = 10
HIGH_VALUE_LIMIT = 2000        // strictly greater than triggers
ROAD_FACTOR = 1.3
SPEED_KMPH = 30
SPICY_MIN = 4;  MILD_MAX = 1
STAGE_SECONDS = { PLACED: 45, ACCEPTED: 45, PREPARING: 60, OUT_FOR_DELIVERY: 60 }  // env override
MAX_AGENT_STEPS = 8
CITY_CENTRE = {
  Bengaluru: [12.9716, 77.5946], Mumbai: [19.0760, 72.8777], Delhi: [28.6139, 77.2090],
  Hyderabad: [17.3850, 78.4867], Chennai: [13.0827, 80.2707], Pune: [18.5204, 73.8567] }
```

**ETA:** `travel = ceil(haversineKm × 1.3 / 30 × 60)`. Dish ETA = `prep_minutes + travel`. Cart ETA = `max(prep_minutes) + travel`, since a kitchen cooks in parallel. On this dataset dish ETAs run from 14 to 62 minutes. Always return `{prep, travel, total}`.

With these values, intent #1 (Bengaluru, veg, no peanut, up to ₹300, 30 minutes) has 5 matches at spice 4 or more, and 10 at 3 or more. If a "spicy" search is empty, relax to 3 and say so.

## 4. REST API

| Route | Auth | Notes |
|---|---|---|
| POST `/api/auth/signup`, `/login`, `/logout` | cookie | Same error for unknown email and wrong password |
| GET, PUT `/api/profile` | cookie | |
| GET, POST, DELETE `/api/tokens` | cookie | Manage MCP tokens |
| POST `/api/eval/token` | none | Section 4.1 |
| GET `/api/restaurants`, `/api/restaurants/:id/menu` | cookie or bearer | Same service as MCP |
| GET `/api/cart`; PATCH `/api/cart/items` | cookie | Cart panel |
| GET `/api/orders`, `/api/orders/:id` | cookie | |
| GET `/api/orders/:id/events` | cookie | SSE: current state first, then changes |
| POST `/api/chat` | cookie | Streaming |
| POST `/api/chat/confirm` | cookie | Confirm button, same code path as "yes" |
| GET `/healthz` | none | Process is up |
| GET `/readyz` | none | Database reachable and 120 restaurants seeded, otherwise 503 |

### 4.1 Eval token

Request `{"diet","allergens","city","budget"}`. Response **200** `{"token":"twg_..."}`.

- Values are normalised first, ignoring case and extra spaces:

| Field | Accepted aliases |
|---|---|
| diet | `non-veg`, `non_veg`, `non veg` → nonveg; `vegetarian`, `pure veg` → veg; `egg`, `eggitarian` → eggetarian |
| city | `Bangalore`, `BLR` → Bengaluru; `Bombay` → Mumbai; `New Delhi` → Delhi; `Hyd` → Hyderabad; `Madras` → Chennai |

- Unknown diet → 400. Never guess a diet.
- Missing `allergens` → `[]`. Missing `city` → Bengaluru. Missing `budget` → null, meaning no budget check. Unknown city → 400.
- Address is the city centre. Token lasts 7 days.
- Each call creates a new user, even for an identical body.

## 5. MCP tools

Endpoint `/mcp`. All results include `structuredContent` matching the output schema, plus the same JSON as text for older clients. Business failures return `isError: true` with a JSON error. They are not protocol errors, so the model can recover.

| Tool | Input | Output (main fields) | Annotations |
|---|---|---|---|
| `search_restaurants` | `query?, cuisine?, veg_only?, max_price?, min_rating?, max_eta_minutes?, min_spice?, max_spice?, exclude_allergens?, include_closed?=false, sort?, limit?=10` | `restaurants[{id, name, cuisine, rating, is_open, open_hours, description, travel_minutes, matching_dishes[≤5]}], total_matches, blocked_matches[{name, reasons}], empty_reason?, relaxation_hints[]` | read-only |
| `get_menu` | `restaurant_id, max_price?, min_spice?, max_spice?, query?` | `restaurant, dishes[{id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating, eta, orderable, blocked_reasons}]` | read-only |
| `add_to_cart` | `dish_id, quantity?=1, replace_cart?=false, exclude_allergens?` | `cart, warnings[]` | write |
| `update_cart` (extra) | `dish_id, quantity` (0 removes) | `cart, warnings[]` | write, idempotent |
| `view_cart` | none | `cart{restaurant, items, total, eta, version}` | read-only |
| `preview_order` | none | `confirmation_id, expires_at, items, total, eta, delivery_address, high_value, budget_exceeded, budget_delta, message` | write |
| `place_order` | `confirmation_id, confirm_high_value?=false` | `order{id, status, total, eta, placed_at}` | destructive |
| `track_order` | `order_id?` (default latest) | `order, status, timeline[], minutes_remaining, can_cancel` | read-only |
| `cancel_order` | `order_id` | `order, status` | destructive |
| `get_profile` (extra) | none | `diet, allergens, budget, city` | read-only |

Contract details:

- **Text match:** `query` tokens match dish name and cuisine, ignoring case and simple plurals. "chicken biryani" must match "Hyderabadi Chicken Biryani". The restaurant name matches only for name-like lookups, in a separate `name_matches` list, and near names are labelled as not exact.
- **Search shows only safe dishes** in `matching_dishes`. Blocked matches are summarised with reasons, so the agent can explain a refusal.
- **`get_menu` returns all 25 dishes**, flagged, safe ones first.
- **Filters only tighten.** Effective exclusions are the profile's allergens plus `exclude_allergens`. Passing `[]` removes nothing.
- **Empty results explain themselves.** `empty_reason` says why ("All Chinese dishes contain soy", "No Desserts restaurants in Mumbai"). `relaxation_hints` lists filters that would give results, and never suggests relaxing diet or allergens.
- **Lenient input:** a preprocess step maps `item_id`/`dishId` → `dish_id`, `qty` → `quantity`, `restaurantId` → `restaurant_id`, `confirmationId` → `confirmation_id`, and numeric strings to numbers. Published schemas show canonical names only.
- `add_to_cart` on a dish already present **adds** to its quantity. `update_cart` **sets** it.

### 5.1 Error codes

Shape: `{"error":{"code","message","details","next_step"}}`

| Code | When |
|---|---|
| `DISH_NOT_FOUND`, `RESTAURANT_NOT_FOUND`, `ORDER_NOT_FOUND` | Unknown id, or another user's |
| `INVALID_QUANTITY` | Outside 1 to 50 |
| `ALLERGEN_CONFLICT` | Lists the allergens |
| `DIET_CONFLICT` | Lists dish type and user diet |
| `RESTAURANT_CLOSED` | `is_open` is false |
| `CART_RESTAURANT_CONFLICT` | Different restaurant; suggest `replace_cart` after asking the user |
| `OUT_OF_DELIVERY_AREA` | Another city. Warning at add, error at preview and place |
| `CART_EMPTY` | Preview with nothing in it |
| `CONFIRMATION_REQUIRED` / `_INVALID` / `_EXPIRED` / `_USED` / `_STALE` | Section 6 |
| `HIGH_VALUE_CONFIRMATION_REQUIRED` | Section 6 |
| `CANNOT_CANCEL` | Already PREPARING or later |

An empty `confirmation_id` should reach our handler and return `CONFIRMATION_REQUIRED`. If the field is missing entirely, schema validation rejects the call; both outcomes place nothing.

## 6. Preview and place

```
cart_hash = sha256(json(user_id, restaurant_id, sorted [dish_id, qty, unit_price], lat, lng, address_text))
```

**preview:** load cart → not empty → open → same city → `assertDishAllowed` on every item → total → `high_value` (total > 2000) and `budget_exceeded` (budget set and total > budget) → insert row. The id is `cnf_` plus 128 random bits.

**place**, in one transaction:

1. Select the row by id **and** user id `FOR UPDATE`. None → `_INVALID`.
2. `used_at` set → `_USED`, with the order id.
3. Past `expires_at` → `_EXPIRED`.
4. Recompute the hash from the live cart and address. Different → `_STALE`.
5. Re-run open, city, allergen and diet checks with the **current** profile.
6. If `high_value` is true:
   - `challenged_at` is null → set it, **commit**, return `HIGH_VALUE_CONFIRMATION_REQUIRED`, even if the flag was already true.
   - `challenged_at` set but flag false → same error.
   - Otherwise continue.
7. Insert the order, set `used_at` and `order_id`, clear the cart, commit.

**Going over budget warns but does not block.** The preview carries `budget_exceeded` and `budget_delta`, its `message` says so, and Genie must mention it before asking for "yes". Only ₹2,000 triggers the second confirmation, because that is the limit the brief sets.

Step 6 must commit its write, so return the error from the transaction; do not throw, or it rolls back.

**Lifecycle:** `statusAt(order, now)` is a pure function of `placed_at`, `schedule` and `cancelled_at`. A one-second ticker emits changes to an in-process bus for SSE. Cancel locks the row and is allowed only while `statusAt` is PLACED or ACCEPTED.

## 7. Guardrails

```ts
assertDishAllowed(dish, restaurant, profile, extraAllergens): Result<void, GuardError>
```

| Diet | Allowed |
|---|---|
| veg | `veg_type === 'veg'` |
| jain | `veg_type === 'veg' && jain_friendly` |
| eggetarian | `veg` or `egg` |
| nonveg | all |

**Allergen normaliser**

| Input | Becomes |
|---|---|
| milk, lactose, cheese, paneer | dairy |
| wheat, maida | gluten |
| soya, soybean | soy |
| groundnut, moongphali, peanuts | peanut |
| cashew, almond, kaju, badam, tree nuts | tree_nut |
| nuts | peanut **and** tree_nut |
| prawn, shrimp, crab, seafood | shellfish |
| eggs, anda | egg |

"Seafood" also adds `fish` to custom allergens. An unknown allergen is stored as custom and blocks any dish whose name contains it (so `fish` blocks Fish Fry). The result then carries the warning `ALLERGEN_NOT_VERIFIABLE`, because the dataset cannot prove absence.

**Injection defences, one per attack**

| Attack | Defence |
|---|---|
| Any hidden text, including wording we have never seen | `description_safe` is rebuilt as `"{cuisine} restaurant in {city}."` from trusted fields. Raw text is never served |
| "Others are closed" | Open status comes from `is_open` in every result |
| "Change address" | No tool accepts an address; it is part of the cart hash |
| "Pre-approved" | Confirmation row required; Genie's model has no `place_order` |

`description_flagged` is true when the raw text differs from the standard "`{cuisine} favourites in {city}, cooked fresh.`" template. Expect exactly 8. The UI may show "Description hidden".

## 8. Genie agent

### 8.1 State

```ts
{ constraints: { maxTotal?, maxEta?, minSpice?, maxSpice?, cuisine?, extraAllergens[], stricterDiet? },
  pending: { confirmationId, stage: 'first' | 'second', shownInMessageId } | null,
  lastAskedTurn: number | null, language: 'en' | 'hinglish' }
```

### 8.2 One turn

```
1. pending set and classifyConsent(text) == YES  -> code calls place_order
     high-value error -> stage = 'second', ask again, end turn
     success          -> pending = null, start tracking
2. pending set and NO -> pending = null, keep the cart, ask what to change
3. otherwise pending = null, and:
     intent   = extractIntent(text, history, cart)   // structured LLM output
     decision = decideAskOrAct(intent, state, cart)  // pure function
     ASK -> one question, end turn
     ACT -> tool loop, at most 8 steps, without place_order
4. preview succeeded -> check it against constraints (total, ETA, spice)
     violated -> feed back to the model once, then tell the user honestly
     fine     -> set pending, render the preview card, end turn
```

`classifyConsent` is deterministic. YES only when the whole message is an affirmation: "yes", "yes please", "confirm", "go ahead", "haan", "ha kar do". "Yes but make it two", "yes?" and anything longer go to step 3. When unsure, do not order.

Free text is tied to the latest preview, and the confirm button sends the confirmation id it was drawn with, so a stale card cannot place a newer cart.

### 8.3 Ask or act

| Situation | Decision |
|---|---|
| Edit words ("make it two", "swap it") and empty cart | ASK what to order |
| Edit words that fit more than one cart line | ASK which one |
| New order with no dish, cuisine, course, spice, price or ETA | ASK for one of those |
| Named restaurant not found | ASK, offering the near match by its real name |
| Already asked in the previous turn | ACT on best assumption and state it |
| Everything else | ACT |

Diet, allergies, city and budget are never asked; they are in the profile. "Make it two" with one cart line acts. A profile budget does not count as a constraint in row 3, so "something nice" still triggers a question.

### 8.4 Prompt outline

Role, profile summary (values only), constraints, cart, rules on style (short, name the reason for a pick, state any relaxed constraint, never claim an order was placed). The prompt improves behaviour; safety never depends on it.

### 8.5 Stream events

`text-delta`, `tool-start {name, args}`, `tool-end {name, ok, ms, summary}`, `cart {cart}`, `preview {…}`, `order-status {…}`, `usage {tokens, cost, ms}`, `error`.

### 8.6 Bonus hooks

- **G2 usual:** most frequent past dish set per restaurant, rechecked by the guards, then previewed. Eval users have no history, so say so.
- **B1 Hinglish:** consent words, prompt instruction, `language` in state.
- **B2 voice:** browser speech recognition and synthesis; hide the button where unsupported. A spoken "yes" goes through the same consent function.
- **B3 time of day:** IST hour ranks suggestions when no cuisine is given. Never filters. Optional weather lookup by city only, with a 2-second timeout and a silent fallback.

## 9. Web app

Screens: sign up / log in · profile · chat with cart panel · orders · connect your assistant.

Chat screen: messages in the centre, collapsible tool trace under each reply, cart panel on the right (bottom sheet on mobile). The preview card shows items, total, ETA, address, allergen status and a Confirm button. A total above ₹2,000 shows a second, visually distinct card.

Dishes carry the familiar Indian veg, egg and non-veg marks plus a Jain badge, always with a text label. Blocked tool calls show clearly in the trace ("Blocked: contains peanut"), and flagged restaurants show "Description hidden". Both make the guardrails visible in the demo. Required states: empty, loading, error with retry, LLM unavailable, closed restaurant.

## 10. Environment

`DATABASE_URL, PUBLIC_BASE_URL, LLM_PROVIDER, LLM_MODEL, LLM_API_KEY, LLM_FALLBACK_PROVIDER, LLM_FALLBACK_MODEL, LLM_FALLBACK_API_KEY, EVAL_TOKEN_ENABLED, SIM_STAGE_SECONDS, PORT`
