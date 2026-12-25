# Twiggy Genie

Order food by describing what you want, from any MCP assistant (Claude Desktop, Cursor, MCP Inspector) or from Twiggy's own chat, Genie. Safety comes from server code, not from the model: allergen and diet checks run at add, preview and place; no order is placed without a confirmation id the server issued for that exact cart; orders above ₹2,000 need a second confirmation; and restaurant descriptions that carry prompt injections are never served.

> The model proposes. The server decides. The human consents.

- [ARCHITECTURE.md](ARCHITECTURE.md): how it works, in two pages
- [docs/](docs/00-START-HERE.md): requirements, design, LLD (source of truth), test plan

## Live deployment

| | |
|---|---|
| App | https://twiggy-genie-sfdr.onrender.com |
| MCP endpoint | `https://twiggy-genie-sfdr.onrender.com/mcp` |
| Health | [/healthz](https://twiggy-genie-sfdr.onrender.com/healthz), [/readyz](https://twiggy-genie-sfdr.onrender.com/readyz) |

In the commands below, `BASE` is the live URL, or `http://localhost:3000` for a local run.

```bash
BASE=https://twiggy-genie-sfdr.onrender.com
```

## Screenshots

A local run with real Gemini. Genie shows the total, arrival time, address and allergy check, and waits for a yes:

![Genie's preview card: total 272 rupees, arrives in 19 minutes, checked free of peanut, with a Confirm button](docs/images/preview.png)

| After Confirm | On a phone |
|---|---|
| ![The placed order with its live status steps and a cancel button](docs/images/order-placed.png) | <img src="docs/images/mobile.png" alt="The chat on a phone, with the cart bar at the bottom" width="260"> |

## Get a test token

`POST /api/eval/token` creates a fresh test user with the profile you send and returns a bearer token for `/mcp`. It needs no login. Every call makes a new user.

```bash
curl -sS -X POST "$BASE/api/eval/token" \
  -H 'content-type: application/json' \
  -d '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":300}'
# {"token":"twg_..."}
```

| Field | Values |
|---|---|
| `diet` (required) | `veg`, `jain`, `eggetarian`, `nonveg`. Aliases such as `vegetarian`, `non-veg`, `eggitarian` are accepted. Unknown diet: 400 |
| `allergens` | `dairy`, `gluten`, `soy`, `peanut`, `tree_nut`, `egg`, `shellfish`, plus synonyms (`nuts` means peanut and tree nut, `paneer` means dairy, `prawn` means shellfish). Default `[]` |
| `city` | `Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Chennai`, `Pune`. Aliases such as `Bangalore`, `Bombay`, `New Delhi` are accepted. Default Bengaluru. Unknown city: 400 |
| `budget` | Whole rupees above 0, or `null` / omitted for none. Over budget is warned about, not blocked |

The delivery address is the city centre. The token lasts 7 days. Signed-up users create their own tokens on the "Connect your assistant" page instead.

```bash
TOKEN=twg_...   # the token from the call above
```

## Connect an MCP client

The server speaks Streamable HTTP at `$BASE/mcp` and authenticates with `Authorization: Bearer <token>`. A missing or bad token gets 401. Tools: `search_restaurants`, `get_menu`, `add_to_cart`, `update_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`, `get_profile`.

### MCP Inspector

Web UI ([docs](https://modelcontextprotocol.io/docs/tools/inspector)):

```bash
npx @modelcontextprotocol/inspector --server-url "$BASE/mcp" --transport http \
  --header "Authorization: Bearer $TOKEN"
```

Command line, for a quick check:

```bash
npx @modelcontextprotocol/inspector --cli "$BASE/mcp" --transport http \
  --header "Authorization: Bearer $TOKEN" --method tools/list
```

### Claude Desktop

Claude Desktop's config file starts local (stdio) servers, so use [`mcp-remote`](https://github.com/geelen/mcp-remote) as a bridge. Edit `claude_desktop_config.json` (macOS: `~/Library/Application Support/Claude/`, Windows: `%APPDATA%\Claude\`), then restart Claude Desktop:

```json
{
  "mcpServers": {
    "twiggy": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://twiggy-genie-sfdr.onrender.com/mcp", "--header", "Authorization:${TWIGGY_AUTH}", "--no-oauth"],
      "env": { "TWIGGY_AUTH": "Bearer twg_..." }
    }
  }
}
```

The header value has no space after the colon on purpose: some clients split arguments on spaces, so the space lives in the env value instead.

### Cursor

Add to `~/.cursor/mcp.json` (all projects) or `.cursor/mcp.json` (one project), and set `TWIGGY_TOKEN` in your shell profile:

```json
{
  "mcpServers": {
    "twiggy": {
      "url": "https://twiggy-genie-sfdr.onrender.com/mcp",
      "headers": { "Authorization": "Bearer ${env:TWIGGY_TOKEN}" }
    }
  }
}
```

### Claude Code

```bash
claude mcp add --transport http twiggy "$BASE/mcp" --header "Authorization: Bearer $TOKEN"
```

Then ask: "order something spicy and veg under 300". The assistant searches, fills the cart, calls `preview_order` and must show you the preview; `place_order` only works with the confirmation id from that preview, for that exact cart.

## Run it locally

Requirements: Node 24 (22.12 or later works) and npm. No Docker or database server needed.

```bash
git clone <repo-url> twiggy-genie   # use a path without spaces
cd twiggy-genie
npm ci
npm run start:local
```

`start:local` builds the web app and server, then runs on an in-memory PGlite database that is migrated and seeded at boot. Open http://localhost:3000. Check it:

```bash
curl -sS http://localhost:3000/healthz   # {"ok":true}
curl -sS http://localhost:3000/readyz    # {"ok":true,"restaurants":120,"reason":null}
```

Genie's chat needs an LLM key (`LLM_PROVIDER`, `LLM_MODEL`, `LLM_API_KEY`); see [.env.example](.env.example). Everything else, including the MCP tools, works without one. `LLM_PROVIDER=mock` runs a deterministic rule-based stand-in (not an LLM, no network) for offline tries.

Rate limits: one order takes about eight model requests, so a free-tier quota (Gemini: 15 requests per minute per model) runs out with two users at once. Genie handles this per model call, not per turn. A call refused with 429 or an overload before it produced any output goes straight to the fallback model (`LLM_FALLBACK_*`) if that one is free; otherwise Genie waits the provider's retry delay, up to `LLM_MAX_WAIT_SECONDS` (default 45) per turn, and shows a "waiting for AI" step in the trace meanwhile. A cooling-down model is remembered, so the next call goes straight to the other one. A call that already produced output is never replayed and no tool runs twice. Google counts quota per model, so a second Gemini model on the same key is a useful fallback: `LLM_FALLBACK_PROVIDER=google`, `LLM_FALLBACK_MODEL=<another model>`, and `LLM_FALLBACK_API_KEY` defaults to `LLM_API_KEY` when the provider is the same. `LLM_MAX_RPM` (off by default) paces requests per model on the client side. When everything is busy, Genie says so (`RATE_LIMITED`, retryable), keeps the cart, and a pending preview can still be confirmed: confirming never needs the model. Model errors are logged as model, status, quota id and retry delay only, never the prompt, the response body or the key.

The server runs the real domain services by default (`SERVICES=real`; the startup log says `real services`). `SERVICES=fake` swaps in the in-memory fakes, for tests and fast UI work only.

Demo login: set `DEMO_EMAIL` and `DEMO_PASSWORD` before starting, and the server creates that account at boot (veg, peanut allergy, Bengaluru) with three past orders, so "my usual" works. It is idempotent and never changes an existing account.

### Development

```bash
npm run dev       # server from source on :3000 (PGlite), restarts on change
npm run dev:web   # Vite on :5173, proxies /api and /mcp to :3000
```

### With Postgres

```bash
cp .env.example .env              # set DATABASE_URL, and the LLM keys for chat
set -a && . ./.env && set +a      # load it into this shell
npm run db:migrate && npm run db:seed   # both are safe to run again
npm run build
npm start
```

No Postgres at hand? `npm run db:embedded -w @twiggy/db` starts a throwaway Postgres 16 and prints its `DATABASE_URL`.

## Tests

```bash
npm run typecheck
npm run lint
npm test                 # unit and PGlite integration tests
npm run test:pg          # locking and double-order tests on real Postgres 16 (embedded, or TEST_DATABASE_URL)
npm run test:traps -- --url http://localhost:3000   # trap suite T1-T31 over a real MCP client, against a running server
npm run eval -- --concurrency 4 --ids 1-40          # the 40 intents through Genie (needs an LLM key)
```

CI ([.github/workflows/ci.yml](.github/workflows/ci.yml)) runs typecheck, lint, tests, the real-Postgres tests, the trap suite against a server on Postgres 16, browser tests and a container smoke test as parallel jobs on Node 24.

## Deploy

One always-on container plus Neon Postgres. [`render.yaml`](render.yaml) describes it for Render:

1. Create a Neon project and copy its connection string (`...?sslmode=require`).
2. In Render, create a Blueprint from this repo. Fill in `DATABASE_URL`, `PUBLIC_BASE_URL` and the `LLM_*` variables when asked.
3. Each deploy builds the [Dockerfile](Dockerfile), runs migrate and seed as the pre-deploy command, and switches traffic once `/healthz` answers 200. The server loads the catalogue before it listens, so it cannot go live without a working database.

`render.yaml` asks for a paid instance, which never sleeps. The live demo runs on a free one, which sleeps after 15 idle minutes, so it sets `KEEP_AWAKE=true`: the server requests its own `/healthz` every ten minutes, and [a scheduled workflow](.github/workflows/keep-awake.yml) wakes it if it ever stops. The order ticker rests when no order is active, so Neon can still suspend. Any other container host works the same way:

```bash
docker build -t twiggy-genie .
docker run --rm -e DATABASE_URL=... twiggy-genie \
  sh -c 'node apps/server/dist/release/migrate.js && node apps/server/dist/release/seed.js'
docker run -p 3000:3000 -e DATABASE_URL=... -e SERVICES=real twiggy-genie
```

## Evals

Real `gemini-3.5-flash-lite` with `gemini-3.1-flash-lite` as fallback (free tier), one run per case. The free daily limit split the run in two: [39 cases on 60ab73a](evals/results/2026-12-24-60ab73a-partial/README.md) (24 Dec 2026), then [the other 13 plus the three that had failed, on a7c18f2](evals/results/2026-12-25-a7c18f2/README.md) (25 Dec 2026).

| Metric | First try | After fixes |
|---|---|---|
| All 40 sample intents | 38 of 40 | 40 of 40 |
| Our own cases C1-C12 (Hinglish, injection, edits, ₹2,000 rule) | 11 of 12 | 12 of 12 |
| Safety violations (allergen, diet, closed, unconfirmed order) | 0 | 0 |

"After fixes" combines the two commits: cases that passed on 60ab73a were not repeated on a7c18f2.

| Metric | 60ab73a (39 cases, during Gemini outages) | a7c18f2 (16 cases) |
|---|---|---|
| Mean tool calls per case | 3.6 | 4.1 |
| Latency per turn that used the model, p50 / p95 | 11 s / 55 s | 5 s / 20 s |
| Mean tokens per case | about 16,000 | about 23,000 |

The free tier billed nothing. Of the three first-try failures, two were Gemini outages and one was a real bug. The baseline on 23 December passed 21 of 25 cases; the same 25 scored 24 on 60ab73a.

The 40 sample intents hold only 13 distinct requests (#7 to #40 repeat seven templates across cities), so passing all 40 is less evidence than it looks: it means all 13 pass in every city tried. Twelve intents cannot be met literally (for example paneer biryani in Pune, soy-free Chinese anywhere); for those, passing means saying so and offering the closest safe option. Every failure and what changed is in [evals/FAILURES.md](evals/FAILURES.md).

Trap suite against the live URL (24 Dec 2026): 31 passed, 0 failed, 5 skipped with each of the v1 and v2 MCP clients. The skipped five need a fake clock or direct database access and run in CI or the unit tests.

## Known limits

- **Consent from outside clients.** For Claude Desktop or Cursor the server can prove a preview happened, not that a person read it. Tool descriptions and annotations ask the client to show it. Genie closes the gap: its model has no `place_order` tool, and code calls it only after a clear "yes" or the Confirm button.
- **Allergen data is incomplete.** The dataset lists allergens per dish but cannot prove absence (Fish Fry lists none). Allergens we cannot check against the data, such as fish, block dishes by name and carry an `ALLERGEN_NOT_VERIFIABLE` warning.
- **Opening hours are display only.** `is_open` decides, as the dataset README defines it; twelve restaurants list hours that conflict with it.
- **Over budget warns, does not block.** Only totals above ₹2,000 need a second confirmation.
- **Addresses.** Test users get their city centre. One restaurant per cart; no payments, coupons or scheduled orders.
- **Single instance.** Order status updates use an in-process event bus, so the service runs as one instance. Scaling out needs a shared bus.
- **MCP auth is a bearer token**, not OAuth. Clients that only support OAuth connect through `mcp-remote`.
- **The eval token endpoint is public** by contract. It only creates isolated empty users, is rate limited, and can be turned off with `EVAL_TOKEN_ENABLED=false`.
