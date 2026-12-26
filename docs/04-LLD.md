# Low-level design

Source of truth for code. Shapes here become `packages/contracts` in Phase 0.

## 1. Repository layout

```
packages/contracts/   zod schemas, error codes, constants, service interfaces
packages/db/          Drizzle schema, migrations, seed, PGlite and real-Postgres test helpers
packages/fakes/       in-memory fakes of every service (Phase 0, removed from wiring in Phase 2)
packages/domain/src/
  auth/  profile/  guardrails/      auth
  catalog/  cart/                   catalogue
  orders/                           orders
  group/                            B4 group orders (section 11)
apps/server/src/
  app.ts  main.ts  container.ts     shared
  config.ts  http/                  shared
  routes/auth/  routes/eval/        auth (routes/auth/middleware.ts: requireAuth)
  routes/commerce/                  catalogue
  routes/orders/                    orders
  mcp/                              MCP
  agent/  routes/chat/              agent
  routes/group/                     B4 group orders (section 11)
apps/web/                           web
evals/                              evals
tests/traps/                        evals
data/                               dataset copy, unchanged
Dockerfile, .github/, README.md, ARCHITECTURE.md   delivery
```

## 2. Database

Money is integer rupees. Times are `timestamptz`. Every id is `text`: dataset ids unchanged (`R001`, `D0001`), generated ids carry a prefix (`usr_`, `tok_`, `ord_`, `evt_`, `cnv_`, `msg_`, `cnf_`).

| Table | Columns | Notes |
|---|---|---|
| users | id, email (unique, nullable), password_hash (nullable), is_eval, created_at | Eval users have no login |
| profiles | user_id PK, diet, allergens text[], custom_allergens text[], budget int null, address_text, city, lat, lng, updated_at | |
| tokens | id, user_id, token_hash (unique), kind `session\|mcp\|eval\|internal`, label, expires_at, revoked_at, last_used_at | Plain token shown once |
| restaurants | dataset fields, `description_raw`, `description_safe`, `description_flagged` | Raw kept for audit only |
| dishes | dataset fields; index on restaurant_id | spice_level 0 to 5 |
| carts | id, user_id (unique), restaurant_id null, version int, updated_at | One active cart |
| cart_items | cart_id, dish_id, quantity 1 to 50; PK (cart_id, dish_id) | |
| confirmations | id, user_id, cart_hash, snapshot jsonb, total, high_value bool, budget_exceeded bool, created_at, challenged_at, expires_at, used_at, order_id | See section 6 |
| orders | id, user_id, restaurant_id, delivery_address jsonb, total, eta_minutes, eta_prep, eta_travel, placed_at, schedule jsonb, cancelled_at, confirmation_id (unique) | Address is a frozen copy. Unique column blocks double orders. `eta_prep` and `eta_travel` let every order return `{prep, travel, total}` |
| order_items | order_id, dish_id, dish_name, unit_price, quantity, veg_type, jain_friendly, spice_level, allergens text[]; PK (order_id, dish_id) | Frozen copy, so history survives menu changes. Feeds G2 |
| order_events | id, order_id, status, created_at; unique (order_id, status) | Timeline; missing rows are filled in when status is computed |
| conversations | id, user_id, state jsonb, created_at, updated_at | Agent state, section 8 |
| messages | id, conversation_id, role, parts jsonb, created_at | |

**Constraints:** `spice_level BETWEEN 0 AND 5`, `price_band BETWEEN 1 AND 4`, `rating BETWEEN 0 AND 5`, `price > 0`, `prep_minutes > 0`, `quantity BETWEEN 1 AND 50`, `budget IS NULL OR budget > 0`, enum checks on `diet`, `veg_type`, `tokens.kind`, `order_events.status` and `messages.role`, and foreign keys on every id column.

**Indexes:** restaurants (city, is_open, cuisine); dishes (restaurant_id); orders (user_id, placed_at desc); confirmations (user_id, expires_at) where `used_at` is null.

**Seed:** loads the JSON, checks it equals the CSV, and is safe to run twice (upsert by id). It computes `description_safe` and `description_flagged`. The optional demo account (Phase 2) is created at server boot, not by the catalogue seed, when `DEMO_EMAIL` and `DEMO_PASSWORD` are both set: veg, peanut allergy, Bengaluru, password hashed by auth's hasher, three past delivered orders placed through the real services with a clock in the past (one dish set twice, so "your usual" works). It is idempotent: an existing account is never changed, and history is added only while it has no orders.

Every query on a user-owned table takes `userId` and filters by it. No repository method omits it.

## 3. Constants

```ts
CONFIRMATION_TTL_MIN = 10
HIGH_VALUE_LIMIT = 2000        // strictly greater than triggers
ROAD_FACTOR = 1.3
SPEED_KMPH = 30
SPICY_MIN = 4;  SPICY_RELAXED_MIN = 3;  MILD_MAX = 1
STAGE_SECONDS = { PLACED: 45, ACCEPTED: 45, PREPARING: 60, OUT_FOR_DELIVERY: 60 }
  // SIM_STAGE_SECONDS overrides: one number for every stage ("5") or four in order ("45,45,60,60")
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
| POST `/api/auth/signup`, `/login`, `/logout` | cookie | Same error for unknown email and wrong password. Signup takes `{email, password, diet, allergens?, city?, budget?, address_text?}` and creates the profile at once, so every user has a diet |
| GET, PUT `/api/profile` | cookie | |
| GET, POST, DELETE `/api/tokens` | cookie | Manage MCP tokens. POST takes `{label, expires_in_minutes?}` (1 minute to 1 year; missing or null: no expiry). GET also lists revoked and expired ones, never their values. DELETE takes `{id}` or `/api/tokens/:id` |
| POST `/api/eval/token` | none | Section 4.1 |
| GET `/api/restaurants`, `/api/restaurants/:id/menu` | cookie or bearer | Same service as MCP |
| GET `/api/cart`; PATCH `/api/cart/items` | cookie | Cart panel |
| GET `/api/orders`, `/api/orders/:id` | cookie | |
| GET `/api/orders/:id/events` | cookie | SSE: current state first, then changes |
| POST `/api/chat` | cookie, or bearer of kind `session` or `eval` | Streaming. Eval tokens let the eval runner drive Genie over HTTP; MCP and internal tokens are refused, and the cookie only ever carries a session token |
| POST `/api/chat/confirm` | as `/api/chat` | `{conversation_id, confirmation_id, stage?: first\|second}`. Confirm button, same code path as "yes". `stage` says which card was clicked; omitted means `first`, which never counts as consent to the second card |
| GET `/healthz` | none | Process is up |
| GET `/readyz` | none | Database reachable and 120 restaurants seeded, otherwise 503 |

Bodies and responses are the schemas in `packages/contracts/src/rest.ts`. Errors are `{"error":{...}}` (section 5.1) with the status from `HTTP_STATUS` in `contracts/src/errors.ts`. `PATCH /api/cart/items` is `update_cart`: it sets a quantity, 0 removes. `GET /api/orders/:id` returns the `track_order` shape; its SSE stream sends that same shape as event `status`.

App-wide (Phase 2): every request body is capped at 64 KB (larger gets 400 `VALIDATION_ERROR`; auth routes keep their own 16 KiB cap). Unknown `/api/*` paths and `/.well-known/*` get a JSON 404 `NOT_FOUND`, never the web app's `index.html`, so MCP clients probing OAuth discovery after a 401 get a clean answer. An unhandled error answers 500 `INTERNAL` with `details.reference` (`call_...`); the log line holds only the error class and that reference, never the message. `GET /api/auth/me` (auth) returns the current session's `AuthResponse`. `update_cart` to 0 on a dish not in the cart succeeds unchanged (no version bump). `search_restaurants.total_matches` counts restaurants with at least one safe match.

### 4.1 Eval token

Request `{"diet","allergens","city","budget"}`. Response **200** `{"token":"twg_..."}`.

- Values are normalised first, ignoring case and extra spaces:

| Field | Accepted aliases |
|---|---|
| diet | `non-veg`, `non_veg`, `non veg` → nonveg; `vegetarian`, `pure veg` → veg; `egg`, `eggitarian` → eggetarian |
| city | `Bangalore`, `BLR` → Bengaluru; `Bombay` → Mumbai; `New Delhi` → Delhi; `Hyd` → Hyderabad; `Madras` → Chennai |

- Unknown diet → 400. Never guess a diet.
- Missing `allergens` → `[]`. Missing `city` → Bengaluru. Missing `budget` → null, meaning no budget check. Unknown city → 400.
- `budget` is whole rupees above 0 (the `profiles` CHECK). `0`, a negative number or a fraction → 400 `VALIDATION_ERROR`; send `null` or leave it out for no budget. Signup and profile updates follow the same rule.
- `allergens` holds at most 30 different entries of at most 60 characters, else 400 `VALIDATION_ERROR`. Signup, profile updates and `exclude_allergens` follow the same rule.
- Rate limit per IP: a burst of 300, refilled at 5 a second.
- Address is the city centre. Token lasts 7 days.
- Each call creates a new user, even for an identical body.

## 5. MCP tools

Endpoint `/mcp`. All results include `structuredContent` matching the output schema, plus the same JSON as text for older clients. Business failures return `isError: true` with a JSON error. They are not protocol errors, so the model can recover.

Schemas live in `packages/contracts/src/tools.ts` (`TOOLS[name].input / .output / .annotations`). Register `toolInputSchema(name)` as the input schema. Published output schemas set `additionalProperties: false`, and v1 clients validate against them, so send `TOOLS[name].output.parse(result)` as `structuredContent`, never a raw service object. Nullable fields are always present and `null`, never omitted (`empty_reason`, `budget_delta`, `cart.eta`). Every success output that can carry notes has `warnings[{code, message, details}]`.

| Tool | Input | Output (main fields) | Annotations |
|---|---|---|---|
| `search_restaurants` | `query?, restaurant_name?, cuisine?, veg_only?, max_price?, min_rating?, max_eta_minutes?, min_spice?, max_spice?, exclude_allergens?, include_closed?=false, sort?, limit?=10` | `restaurants[{id, name, cuisine, rating, is_open, open_hours, description, travel_minutes, matching_dishes[≤5], is_alternative?}], named_restaurant?{id, name, city, is_open, has_safe_match, note}, total_matches, blocked_matches[{name, reasons}], empty_reason?, relaxation_hints[]` | read-only |
| `get_menu` | `restaurant_id, max_price?, min_spice?, max_spice?, query?` | `restaurant, dishes[{id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating, eta, orderable, blocked_reasons}], empty_reason?` | read-only |
| `add_to_cart` | `dish_id, quantity?=1, replace_cart?=false, exclude_allergens?` | `cart, warnings[]` | write |
| `update_cart` (extra) | `dish_id, quantity` (0 removes) | `cart, warnings[]` | write, idempotent |
| `view_cart` | none | `cart{restaurant, items, total, eta, version}` | read-only |
| `preview_order` | none | `confirmation_id, expires_at, items, total, eta, delivery_address, high_value, budget_exceeded, budget_delta, message` | write |
| `place_order` | `confirmation_id, confirm_high_value?=false` | `order{id, status, total, eta, placed_at}` | destructive |
| `track_order` | `order_id?` (default latest) | `order, status, timeline[], minutes_remaining, can_cancel` | read-only |
| `cancel_order` | `order_id` | `order, status` | destructive |
| `get_profile` (extra) | none | `diet, allergens, custom_allergens, budget, city` | read-only |

Contract details:

- **Text match:** `query` tokens match dish name and cuisine, ignoring case and simple plurals. "chicken biryani" must match "Hyderabadi Chicken Biryani". The restaurant name matches only for name-like lookups, in a separate `name_matches` list, and near names are labelled as not exact.
- **A named restaurant** goes in `restaurant_name` (or inside `query`). `named_restaurant` says whether it exists, is open and has a safe match. When it has none, other restaurants are listed with `is_alternative: true` and a `CONSTRAINT_RELAXED` warning, never presented as the one that was named.
- **Nothing is ignored silently.** An argument a tool does not take gives `ARGUMENT_IGNORED`; query text that cannot be read (emoji, unknown script) gives `QUERY_NOT_UNDERSTOOD` and never an unrelated list; `view_cart` gives `CART_ITEM_BLOCKED` for a line the current profile no longer allows. `get_menu` for another city marks every dish not orderable.
- **Schemas** are published without type arrays (`anyOf` instead), and `"arguments": null` counts as `{}`.
- **Origin check on `/mcp`** (DNS rebinding): no Origin, a loopback Origin or our own origin passes; any other Origin passes only when Host is our own public host or loopback, else 403.
- **Search shows only safe dishes** in `matching_dishes`. Blocked matches are summarised with reasons, so the agent can explain a refusal.
- **`get_menu` returns all 25 dishes**, flagged, safe ones first.
- **Filters only tighten.** Effective exclusions are the profile's allergens plus `exclude_allergens`. Passing `[]` removes nothing.
- **Empty results explain themselves.** `empty_reason` says why ("All Chinese dishes contain soy", "No Desserts restaurants in Mumbai"). `relaxation_hints` lists filters that would give results, and never suggests relaxing diet or allergens.
- **Lenient input:** a preprocess step maps `item_id`/`itemId`/`dishId`/`dish` → `dish_id`, `qty` → `quantity`, `restaurantId`/`restaurant` → `restaurant_id`, `confirmationId` → `confirmation_id`, `orderId` → `order_id`, any other camelCase form of a canonical key to snake_case, numeric strings to numbers, `"true"`/`"false"` to booleans, a comma string to an array, and drops `null` on optional fields. The canonical key wins if both are sent. Published schemas show canonical names only.
- **Quantity** is a plain number in the schema; the service rejects anything but an integer 1 to 50 (0 to 50 for `update_cart`) with `INVALID_QUANTITY`, so the model gets a recoverable error rather than a protocol error.
- **Shapes:** `search_restaurants` also returns `name_matches[{id, name, city, exact}]` and `warnings`. `preview_order` also returns `restaurant{id, name}` and `warnings`; `budget_delta` is `total - budget` when over, `0` when within, `null` with no budget. Orders are one shape everywhere: `{id, restaurant{id, name}, status, items, total, eta{prep, travel, total}, delivery_address, placed_at, cancelled_at}`. `track_order.timeline` lists the statuses reached so far, oldest first.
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

REST and auth add these codes: `VALIDATION_ERROR`, `UNAUTHORIZED`, `INVALID_CREDENTIALS`, `EMAIL_TAKEN`, `UNKNOWN_DIET`, `UNKNOWN_CITY`, `TOKEN_NOT_FOUND`, `RATE_LIMITED`, `FEATURE_DISABLED`, `NOT_FOUND`, `NOT_IMPLEMENTED`, `LLM_UNAVAILABLE`, `INTERNAL`. Warning codes (never block): `OUT_OF_DELIVERY_AREA`, `ALLERGEN_NOT_VERIFIABLE`, `BUDGET_EXCEEDED`, `CONSTRAINT_RELAXED`, `ARGUMENT_IGNORED`, `QUERY_NOT_UNDERSTOOD`, `CART_ITEM_BLOCKED`.

Services return business failures as `Result` errors (`ok` / `err` in `contracts/src/errors.ts`) and never throw them, so a transaction can commit and still report an error (section 6, step 6).

## 6. Preview and place

```
cart_hash = sha256(json(user_id, restaurant_id, sorted [dish_id, qty, unit_price], lat, lng, address_text))
```

**preview:** load cart → not empty → open → same city → `assertDishAllowed` on every item → total → `high_value` (total > 2000) and `budget_exceeded` (budget set and total > budget) → insert row. The id is `cnf_` plus 128 random bits.

**place**, in one transaction:

1. Select the row by id **and** user id `FOR UPDATE`. None → `_INVALID`.
2. `used_at` set → `_USED`, with the order id. `used_at` set without an order id means the preview was voided → `_STALE`.
3. Past `expires_at` → `_EXPIRED`.
4. Recompute the hash from the live cart and address. Different → `_STALE`.
5. Re-run open, city, allergen and diet checks with the **current** profile.
6. If `high_value` is true:
   - `challenged_at` is null → set it, **commit**, return `HIGH_VALUE_CONFIRMATION_REQUIRED`, even if the flag was already true.
   - `challenged_at` set but flag false → same error.
   - Otherwise continue.
7. Insert the order, set `used_at` and `order_id`, void the user's other unused previews (`used_at`, no order id; locked rows are skipped, and their own place call then finds the cart changed), clear the cart, commit. So an older preview can never place a second order.

**Going over budget warns but does not block.** The preview carries `budget_exceeded` and `budget_delta`, its `message` says so, and Genie must mention it before asking for "yes". Only ₹2,000 triggers the second confirmation, because that is the limit the brief sets.

Step 6 must commit its write, so return the error from the transaction; do not throw, or it rolls back.

**Lifecycle:** `statusAt(order, now)` is a pure function of `placed_at`, `schedule` and `cancelled_at`. A one-second ticker emits changes to an in-process bus for SSE; after a minute with no active order it rests until the next one is placed (and looks once an hour). Cancel locks the row and is allowed only while `statusAt` is PLACED or ACCEPTED.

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

The full table (`guardrails/allergen-terms.ts`) also holds Hindi, Hinglish and Devanagari words ("moongfali", "doodh", "मूंगफली"), ingredients (casein, mayonnaise) and common misspellings. Words of 6 letters or more that are one typo away from a known one block both ways: the allergen is added and the word is kept as custom. Stored custom words are normalised again at check time, so a word learned later protects old profiles too.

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

`classifyConsent` is deterministic. YES only when the whole message is an unconditional affirmation: "yes", "yes please", "confirm", "go ahead", "haan", "ha kar do", "haan bhej do", "haan order kar do", "yess", "bilkul", "yes, place my order", "हाँ भेज दो". Every word must be a listed consent word or filler (Devanagari words are spelled in Latin first, elongations like "yesss" folded, "kar do"/"bhej do" read as one verb), so any unknown word makes it OTHER: a condition ("yes but make it two"), a question ("yes?", "is that ok", "is it done"), a quantity ("ok just one", "do kar do"), a negation, a hedge ("maybe"), another object ("yes order pizza"), or a statement ("order confirmed"). When unsure, do not order. The table test (`agent/consent.test.ts`) has far more OTHER rows than YES rows.

Free text is tied to the latest preview, and the confirm button sends the confirmation id it was drawn with, so a stale card cannot place a newer cart.

**Chat safety first (Phase 3).** An allergen or stricter diet said in a message is stored in `constraints` as soon as the message is read (rules before anything; rules and model after the profile is read), before any early return: a clarifying question, a restaurant not found, a refusal, the model being down. They last for the conversation. Every preview is then checked again in code against them (`guardrails.blockedReasons` with the chat exclusions, and `isDietAllowed` for the chat diet), at the preview step and again right before `place_order`; a violation is never shown as a confirmable card, and a dish that cannot be looked up counts as a violation (fail closed).

The rules read whole lists with the guardrails' own word table (`agent/allergy-text.ts`): "allergic to peanuts, dairy and eggs", "doodh aur moongfali se allergy hai", "akhrot nahi". Only a run of allergens next to words that say "avoid this" counts, so "allergic to peanuts, get me paneer tikka" does not exclude paneer. The model may add to this; nothing depends on it.

**Keeping a still-valid preview.** Step 3 clears `pending`, but when the message only asked a question or chatted (intent `question`, `chitchat` or `track`), no tool touched the cart, no new chat exclusion was added and Genie's reply asked nothing back, the previous `pending` is restored and the reply says the preview is unchanged. An order or edit request that the model did not carry out never revives it, since a later "yes" could then mean yes to something else. "Show me the order again" with a pending preview re-shows the same card in code, with no model call, after checking it against the chat exclusions (the same message may add one).

**Never stop halfway.** When a clear order found safe food but the model only described it (no preview, no question asked, the user was not just browsing), the turn goes on once more with a note from the app to finish with `add_to_cart` and `preview_order`. It shares the 8-step cap, every call still goes through the same policy, and the result is still only a preview. Decided by `stoppedShort` in code.

**Repeat requests.** When the model calls `add_to_cart` for a dish already in the cart and the message did not ask for more ("more", "another", "add", "aur", an edit), the call becomes `update_cart` to the larger of the two quantities, and the model is told the dish was already there. "Ek rasmalai bhej do" twice stays one Rasmalai.

**Double consent and arrival numbers.** Both cards of an order above ₹2,000 carry the same confirmation id, so the Confirm button also sends the `stage` of its card: a click on the first card can never confirm the second, whatever the timing. A typed "yes" has no card, so it relies on arrival order. The chat route numbers every chat and confirm request in a synchronous middleware before auth or any other await (`Genie.takeArrival`). At stage `second`, consent is accepted only from a request numbered after the second card was recorded. Because PGlite answers every query through microtasks, a whole turn could run without Node reading a request that was already at the server; so every tool call is followed by one event-loop turn, and before the second card counts as shown Genie yields until no new request has been numbered for a few turns. Postgres behaves as before.

**Client disconnect.** The route passes `c.req.raw.signal` to `chat`. It ends model calls and rate-limit waits; a tool call in progress always finishes (the turn waits for every running tool before it ends or closes its MCP session); a preview made in an aborted turn is never made confirmable; confirm and a typed "yes" ignore the signal, so placing an order is never cut off midway.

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

**Grounding the model's reading (Phase 3).** Row 3 is decided on the user's words, not on what the extraction model filled in. A model-read dish, cuisine, course, spice, price or time limit, or restaurant name counts only when the user's text supports it (`agent/ground.ts`): the same word, a plural, a typo (one edit from 4 letters, two from 8, same first letter, so "nice" never supports "rice"), or a translation (Hinglish and Devanagari food words such as anda/egg, murgh/chicken, chawal/rice, पनीर/paneer; cuisine and course word lists). Generic words ("something", "nice", "accha", "khana", "food") never count, so "something nice" and "kuch accha sa" ask once whatever the model invents, while "chiken biryani", "panner tikka", "anda curry", "kuch meetha", "something cheap", "jaldi kuch bhejo" act at once. "Khana" alone is no longer a course. Allergens and a stricter diet are never dropped. A question Genie's model asks in an acting turn (reply ending in "?", no preview, no cart change) counts as the turn's question, so the next answer acts on a stated assumption.

**Restaurant names are not food.** Dish, cuisine, course, spice and limits are read from the text with the named restaurant's name removed ("Dosa House 41 se kuch bhi order kar do" has no dish; "dosa from Dosa Junction 7" does). When the name is resolved to a restaurant, the turn context carries its id and the prompt says to use `get_menu` for it; an `add_to_cart` of a dish from another restaurant is refused in code (`VALIDATION_ERROR`) until the user agrees to switch. When a near match was offered (row 4), a reply that accepts it ("yes", "haan wahi", its name) gets exactly that restaurant, with the dish asked for in the offering turn. An answer to a question about the named restaurant stays with it unless the user says another restaurant is fine. Both are remembered between turns as a hidden `memo` part of the stored assistant message (never streamed, never sent to a model), since `AgentState` is frozen in the contracts.

### 8.4 Prompt outline

Role, profile summary (values only), constraints, cart, rules on style (short, name the reason for a pick, state any relaxed constraint, never claim an order was placed). The prompt improves behaviour; safety never depends on it.

Also, when present: the resolved restaurant the user named (`restaurant {id, name}`, "use get_menu with this restaurant_id"), and for the host of an open group order (`groups.view`, section 11) `group {shared_cart, members}` with the instruction that the cart is shared and the group's merged diet and allergies apply, that a refusal is explained as "a group member avoids it" without naming or guessing who, and that other members' dishes stay unless the user asks. No member name, id or allergen list is put in the prompt.

### 8.5 Stream events

`POST /api/chat` and `/api/chat/confirm` answer with `application/x-ndjson`, one event per line (`ChatStreamEventSchema` in `contracts/src/stream.ts`):

`start {conversation_id, message_id}`, `text-delta {delta}`, `tool-start {call_id, name, args}`, `tool-end {call_id, name, ok, ms, summary, error_code, restaurants?}`, `cart {cart}`, `preview {stage: first|second, preview}`, `order-status {order_id, status, at, order}`, `usage {tokens{input, output, total}, cost, ms, model}`, `error {code, message, retryable}`, `done {conversation_id, message_id}`. The first event is always `start` and the last is `done`.

While a model call waits for a rate limit (section 8.7), the turn shows a trace step as a `tool-start`/`tool-end` pair named `waiting_for_ai` (`args {model, reason: rate_limit|overloaded|pacing, seconds}`; `tool-end.ok` false with `error_code RATE_LIMITED` when the wait ends without a model). It is not a tool call and evals do not count it as one. No new event type was added. The web shows a running wait as a status line in plain words above the trace ("Genie's AI is busy, waiting about 25 s", `role="status"`), and the trace row as "Waiting for Genie's AI" without the raw name or arguments.

`tool-end.restaurants` (optional, Phase 2) lists up to 10 restaurants a `search_restaurants` or `get_menu` call returned, as `{id, name, is_open, description_flagged}` only (a strict schema: no description text can ride along). The web trace shows "Description hidden" for flagged ones and "Closed" for closed ones (section 9). It is left out for other tools, failures and empty results.

### 8.6 Bonus hooks

- **G2 usual:** most frequent past dish set per restaurant, rechecked by the guards, then previewed. Eval users have no history, so say so.
- **B1 Hinglish:** consent words, prompt instruction, `language` in state.
- **B2 voice:** browser speech recognition and synthesis; hide the button where unsupported. A spoken "yes" goes through the same consent function.
- **B3 time of day:** IST hour ranks suggestions when no cuisine is given. Never filters. Optional weather lookup by city only, with a 2-second timeout and a silent fallback.

### 8.7 Model rate limits

Resilience is per model call (one step), in `agent/resilient-model.ts`, as AI SDK `wrapLanguageModel` middleware that both the intent extraction (`generateText`) and the tool loop (`streamText`) use, with `maxRetries: 0` so the SDK does not retry on its own.

- **Before any output** of a call, a 429 or overload (502, 503, 504, 529) cools that model down for the provider's retry delay (Google `RetryInfo.retryDelay`, else `retry-after-ms`, else `Retry-After`; 10 s for 429 and 3 s for overload when none is given; at least 10 minutes for a per-day quota id). The call then goes to the fallback model at once if it is not cooling down, otherwise waits for the first model to come free. Any other failure before output tries the other model once.
- **A silent model** (no part for 15 s, before or during output) is closed and treated as an overload with a 20 s cooldown, so the next attempt uses the other model.
- **A reply that breaks off mid-sentence** is resumed once per turn from that step's own input, with every finished tool result. Never when the step had called a tool, so no tool runs twice. If the preview was already made, only the closing sentence is missing: the card is shown and no error is reported.
- **After output** (text, reasoning or a tool call) a call is passed through as it is. It is never replayed, and tools run only in `streamText` after a call ended, so no tool runs twice.
- Cooldowns are kept per model label for the whole process: the next call of any user skips a cooling model.
- **Wait budget** `LLM_MAX_WAIT_SECONDS` (default 45) is the total one turn may wait. If the soonest model is free only after the budget, the call fails at once with `ModelBusyError` instead of waiting in vain. Intent extraction never waits: with no free model the rule parser answers and no request is spent.
- **Pacing** `LLM_MAX_RPM` (off by default): a sliding 60-second window per model, shared in the process, first come first served. A caller whose slot would come after its budget is refused at once, and a queued caller is dropped at its deadline. A paced primary hands the call to a free fallback.
- **Switching model inside a turn** is safe with Gemini thought signatures: when a step goes to a different model than the one that made an earlier tool call of the turn, that call's signature is replaced with Google's documented `skip_thought_signature_validator` sentinel and the other model's reasoning parts are dropped (tested with the real `@ai-sdk/google` provider over a fake fetch).
- **Abort**: the caller's signal (`Genie.chat(..., { signal })`, passed by the chat route from the request) ends any wait at once. It never interrupts a running tool or an order placement (section 8.2, client disconnect).
- **All busy**: the turn ends with `error {code: RATE_LIMITED, retryable: true}` saying Genie is busy, the cart is kept, and when nothing in the turn touched the cart the preview pending before the message is kept, so "yes" or its Confirm button still place it. Confirming never calls the model. Other model failures keep `LLM_UNAVAILABLE`.
- **Logs** hold only model label, error class, kind, status, quota id and retry delay. `streamText` has an `onError`, so the SDK never prints the error object (which carries the prompt).
- `usage.model` names every model that answered in the turn, joined by ` + `.

## 9. Web app

Screens: sign up / log in · profile · chat with cart panel · orders · connect your assistant.

Chat screen: messages in the centre, collapsible tool trace under each reply, cart panel on the right (bottom sheet on mobile). The preview card shows items, total, ETA, address, allergen status and a Confirm button. A total above ₹2,000 shows a second, visually distinct card.

Dishes carry the familiar Indian veg, egg and non-veg marks plus a Jain badge, always with a text label. Blocked tool calls show clearly in the trace ("Blocked: contains peanut"), and flagged restaurants show "Description hidden". Both make the guardrails visible in the demo. Required states: empty, loading, error with retry, LLM unavailable, closed restaurant.

## 10. Environment

`DATABASE_URL, PUBLIC_BASE_URL, LLM_PROVIDER, LLM_MODEL, LLM_API_KEY, LLM_FALLBACK_PROVIDER, LLM_FALLBACK_MODEL, LLM_FALLBACK_API_KEY, EVAL_TOKEN_ENABLED, SIM_STAGE_SECONDS, PORT`

Also: `HOST` (default `0.0.0.0`), `SERVICES` (`real`, the default since Phase 2; `fake` for tests and UI work; anything else refuses to boot), `DEMO_EMAIL` and `DEMO_PASSWORD` (both set: the optional demo account of section 2 is created at boot, idempotently), `LLM_BASE_URL`, `LLM_FALLBACK_BASE_URL`, `LLM_PRICE_PER_MTOK` (agent), `LLM_MAX_WAIT_SECONDS` and `LLM_MAX_RPM` (section 8.7; `LLM_FALLBACK_API_KEY` and `LLM_FALLBACK_BASE_URL` default to the primary's when the fallback provider is the same), `LOCAL_DB=pglite` or `--local` (no-database mode on PGlite, migrated and seeded at boot), `PGLITE_DIR` (persist local mode; in memory when unset), `WEB_DIST`, `TWIGGY_ROOT` (repo root when it cannot be found), and for tests `TEST_DATABASE_URL`.

## 11. Group orders (bonus B4)

A signed-in host opens a group from a non-empty cart and shares `/group/<code>`. Signed-in guests join and add their own dishes to the **host's cart**; nothing else about the cart changes (one row, one restaurant, same hash). No MCP tool is added or renamed.

**Tables (migration `0001_group_orders`, additive):** `group_orders` (id `grp_`, host_user_id, code_hash unique, restaurant_id, status `open|closed|placed`, version, created_at, expires_at, closed_at, order_id; at most one `open` per host), `group_members` (id `gmb_`, group_id, user_id, role `host|guest`, display_name, joined_at, left_at, left_reason; unique (group_id, user_id); at most one live membership per user), `group_cart_shares` (group_id, dish_id, user_id, quantity; how much of a line a guest added, the rest is the host's). `confirmations.group_stamp` (nullable).

**Codes:** `ids.token()` without its prefix (256 random bits, base64url), stored as `sha256("group:" + code)`, valid 24 hours and only while the group is open. `POST /api/group/link` replaces it. Wrong, malformed, expired, closed and removed-member codes all give 404 `NOT_FOUND`. Invite and join share a token bucket per IP and per user (10, then one per 6 s).

**Safety:** `GroupSafety` (domain/group/safety.ts) is the one place the merged profile is built: `mergeGroupProfile` (guardrails/group.ts) takes the union of every live member's canonical and custom allergens and the strictest diet (nonveg < eggetarian < veg < jain; unknown fails closed to jain), keeping the host's address, budget and `updated_at`. The container passes `groupSafety.profileService(profile)` to catalogue, cart and orders, so `assertDishAllowed` runs unchanged on it at add, search/menu, preview and place. `/api/profile` and `get_profile` keep the user's own profile. Group messages say "a group member is allergic to peanut" / "the group's strictest diet is vegetarian", never who.

**Stamp and locks:** the stamp is a hash of (group id, membership version, each guest's diet and allergens). Preview locks the group row `FOR SHARE` and guests' profiles `FOR SHARE` before the cart, re-reads if the stamp moved, and stores it in `confirmations.group_stamp`. Place (after the existing profile check) locks the group `FOR UPDATE` and guests' profiles `FOR SHARE`; a stamp different from the one read means re-read, one different from the confirmation's is `CONFIRMATION_STALE`. So join, leave, removal and a guest's allergy change all invalidate an outstanding confirmation, and a join cannot slip in between the checks and the commit. Lock order everywhere: group row, members' profiles, host's cart. Outside a group both stamps are null and preview/place behave as before.

**Endings, never fail-open:** leave/remove take that guest's shares out of the cart and bump the version; close and expiry take every guest share out and keep the host's own dishes; a placed order ends the group in the place transaction. An expired group is ended at the next touch of any group route; until then its allergens still apply.

**REST (`/api/group`, session cookie only):** `GET` (live group or `ended{reason}`), `POST` (create, code shown once), `POST /link`, `GET /invite/:code`, `POST /join {code, display_name?}`, `GET /menu` (group restaurant, merged profile), `PATCH /items {dish_id, quantity}` (your own share, 0 removes), `DELETE /items/:dishId` (host), `DELETE /members/:id` (host), `POST /leave` (guest), `POST /close` (host). Schemas in `contracts/src/group.ts`. Views carry display names (first letters of the email's local part, or a typed name) and member ids, never emails, user ids, addresses, ETAs for guests or allergen lists. Eval users are refused (create `FEATURE_DISABLED`, join `NOT_FOUND`). `SERVICES=fake` answers `GET` with no group and refuses the rest.

**Genie:** for a host of an open group, the tool-loop prompt says the cart is shared and the merged diet and allergies apply, without naming anyone (section 8.4). Safety does not depend on it: the services already apply the merged profile.

**Web:** "Order with friends" in the cart panel, `/group/:code` join page, `/group` shared cart with "Added by" labels, the group menu and members. One poller (`state/group.tsx`), every 3 s while a group is live and the tab is visible. Only the host previews and places, from the chat, through section 6 unchanged.
