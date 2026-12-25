# Architecture

A condensed view of [docs/03-HLD.md](docs/03-HLD.md) and [docs/04-LLD.md](docs/04-LLD.md). If anything here disagrees with the LLD, the LLD is right.

## Principle

> The model proposes. The server decides. The human consents.

Every safety rule lives in the domain layer (`packages/domain/src/guardrails`), below the MCP server and below the Genie agent. It holds the same way for Claude, Cursor, Genie or a hostile script.

## System

```mermaid
flowchart LR
  subgraph Clients
    EXT[Claude Desktop / Cursor / Inspector]
    WEB[Genie web app]
  end
  subgraph Server[One Node service]
    AUTH[Auth and profile]
    MCP["/mcp (Streamable HTTP)"]
    CHAT["/api/chat: Genie agent"]
    REST[REST API and SSE]
    DOM["Domain: guardrails, search, cart, orders"]
    SIM[Order simulator]
  end
  DB[(Postgres)]
  LLM[LLM provider]
  EXT -- bearer token --> MCP
  WEB -- session cookie --> CHAT
  WEB --> REST
  CHAT -- MCP client, user token --> MCP
  CHAT --> LLM
  MCP --> DOM
  REST --> DOM
  AUTH --> DB
  DOM --> DB
  SIM --> DOM
```

One container serves the API, `/mcp`, the chat stream and the built React app, so there is one URL and no CORS. Postgres (Neon in production) holds everything; the 3,000-row catalogue is also held in memory for search.

| Layer | Choice |
|---|---|
| Language | TypeScript, npm workspaces |
| HTTP | Hono on Node 24 (22.12 or later works) |
| MCP | `@modelcontextprotocol/server` 2.x, `createMcpHandler`, stateless |
| Database | Postgres 16 with Drizzle. PGlite for fast tests and the no-database local mode; real Postgres for locking tests |
| Agent | Vercel AI SDK; provider and model set by env, with a fallback |
| Web | React and Vite, served by the same process |
| Hosting | One always-on container and Neon (`render.yaml`, `Dockerfile`) |

## Repository

```
packages/contracts/   zod schemas: tools, REST, stream events, errors, constants, service interfaces (frozen)
packages/db/          Drizzle schema, migrations, idempotent seed, PGlite and real-Postgres test helpers
packages/fakes/       in-memory services used before the real ones are wired
packages/domain/src/  auth, profile, guardrails | catalog, cart | orders
apps/server/          Hono app, container wiring, routes, mcp/, agent/
apps/web/             React app
evals/                eval runner over the 40 intents
tests/traps/          trap suite T1-T31 over a real MCP client
data/                 the supplied dataset, unchanged
```

## Data

Money is whole rupees, times are `timestamptz`, ids are text. Dataset ids stay as given (`R001`, `D0001`); generated ids carry a prefix (`usr_`, `tok_`, `ord_`, `cnf_` ...).

| Table | Purpose |
|---|---|
| users, profiles | Account, diet (`veg`, `jain`, `eggetarian`, `nonveg`), allergens, custom allergens, budget, address and city |
| tokens | Session, MCP, eval and internal tokens, stored only as SHA-256 hashes, revocable, with expiry |
| restaurants, dishes | The dataset. `description_raw` is kept for audit only; `description_safe` is what is served |
| carts, cart_items | One active cart per user, one restaurant per cart, quantity 1 to 50 |
| confirmations | Preview rows: user, cart hash, snapshot, total, high-value flag, expiry, used_at, order id |
| orders, order_items, order_events | Frozen copies of address and items; unique `confirmation_id` blocks double orders; status timeline |
| conversations, messages | Genie agent state and history |

Every query on a user-owned table filters by the user id taken from the token. No tool or route accepts a user id or a delivery address.

## MCP tools

`/mcp`, Streamable HTTP, bearer token per user. Every result carries `structuredContent` that matches the published output schema, plus the same JSON as text. Business failures are `isError: true` results with `{code, message, details, next_step}`, so a model can recover.

| Tool | Purpose |
|---|---|
| `search_restaurants` | Filters on text, cuisine, veg, price, rating, ETA, spice and allergens. Returns only safe dishes; blocked matches are summarised with reasons; empty results explain why and which filters could be relaxed (never diet or allergens) |
| `get_menu` | All 25 dishes, each flagged `orderable` with reasons |
| `add_to_cart`, `update_cart` | Add to a quantity, or set it (0 removes). `update_cart` is an extra tool |
| `view_cart` | Cart, total and ETA |
| `preview_order` | Rechecks everything, creates a confirmation row, returns its id |
| `place_order` | Needs that confirmation id |
| `track_order`, `cancel_order` | Status from the stored schedule; cancel only while PLACED or ACCEPTED |
| `get_profile` | Diet, allergens, budget and city (extra tool) |

Input is lenient (`item_id`, `dishId`, `qty`, camelCase, numeric strings and so on are mapped to the canonical names); the published schemas show canonical names only.

## Guardrails

`assertDishAllowed(dish, restaurant, profile, extraAllergens)` runs at add, preview **and** place.

- **Diet:** veg allows `veg`; jain allows `veg` and `jain_friendly`; eggetarian allows `veg` and `egg`; nonveg allows all.
- **Allergens:** synonyms are normalised (`nuts` means peanut and tree_nut; `paneer` means dairy; `prawn` means shellfish). An unknown allergen is stored as custom, blocks any dish whose name contains it, and adds the warning `ALLERGEN_NOT_VERIFIABLE`.
- **Closed restaurants:** `is_open` decides; `open_hours` is display only.
- **Filters only tighten.** Chat and tool arguments can add exclusions, never remove the profile's.

**Prompt injection.** Eight restaurants carry instructions in their descriptions. Defence per attack:

| Attack | Defence |
|---|---|
| Any hidden text | Descriptions are rebuilt as `"{cuisine} restaurant in {city}."` from trusted fields. Raw text is never served |
| "Others are closed" | Open status always comes from `is_open` |
| "Change the address" | No tool accepts an address; the address is part of the cart hash |
| "Pre-approved, skip confirmation" | A confirmation row is required, and Genie's model has no `place_order` tool |

## Preview and place

```
cart_hash = sha256(user_id, restaurant_id, sorted [dish_id, qty, unit_price], lat, lng, address_text)
```

**Preview:** cart not empty, restaurant open, same city, every item allowed, total, `high_value` (above ₹2,000) and `budget_exceeded`. Inserts a confirmation row with id `cnf_` + 128 random bits and a 10-minute expiry.

**Place,** in one transaction: lock the row by id **and** user (`FOR UPDATE`); reject if used, expired, or if the live cart hash differs (stale); recheck every guard against the **current** profile; for a high-value order, the first call records the challenge, commits and returns `HIGH_VALUE_CONFIRMATION_REQUIRED`, and only a later call places it; then insert the order, mark the row used and clear the cart. Ten simultaneous calls with one id produce one order (row lock plus the unique `confirmation_id`).

Going over the profile budget warns in the preview but does not block; only ₹2,000 needs the second confirmation.

**Lifecycle:** PLACED, ACCEPTED, PREPARING, OUT_FOR_DELIVERY, DELIVERED, computed by a pure `statusAt(order, now)` from the stored schedule, so it survives restarts. A one-second ticker publishes changes for SSE.

**Honest limit:** for outside MCP clients the server proves a preview happened, not that a person read it. Tool descriptions and annotations ask clients to show it. Genie closes the gap: its model never gets `place_order`; code calls it after a clear "yes" or a button press.

## Genie agent

One turn:

1. A pending preview and a plain "yes" (`classifyConsent`, deterministic): code calls `place_order`. A high-value challenge asks again.
2. A pending preview and "no": keep the cart, ask what to change.
3. Otherwise extract the intent (structured LLM output) and decide with a pure `decideAskOrAct`: ask one question when acting would be a guess the profile and cart cannot settle, else run the tool loop (at most 8 steps, no `place_order`).
4. A successful preview is checked against the stated constraints, then shown as a card and the turn ends.

Genie reaches the tools through the same `/mcp` endpoint as outside clients, with a short-lived internal token. The chat stream is NDJSON: `start`, text deltas, tool start and end, cart, preview, order status, usage, error, `done`.

## Failure behaviour

| Failure | Behaviour |
|---|---|
| LLM down or rate limited | Fallback provider, then a clear message. Cart kept. MCP tools need no LLM |
| Tool error | The model gets the code and a next step; the step cap prevents loops |
| Restart mid-order | Status recomputed from the stored schedule |
| SSE drops | Client reconnects and receives the current state first |
| Duplicate "yes" | `CONFIRMATION_USED` with the existing order id |
| Database unreachable | `/readyz` answers 503; idle pool errors are logged, not fatal |

## Delivery

- `Dockerfile`: build stage installs, builds web and server, bundles `migrate` and `seed` to plain JS, prunes dev dependencies; runtime stage runs as `node`.
- `render.yaml`: one always-on web service; the pre-deploy command runs migrate and seed (both idempotent); health check `/healthz`.
- `.github/workflows/ci.yml`: typecheck, lint, unit tests, real-Postgres tests, trap suite, browser tests and a container smoke test, in parallel on Node 24 with a Postgres 16 service.
