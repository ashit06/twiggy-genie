# High-level design

## 1. Principle

> The model proposes. The server decides. The human consents.

Every safety rule sits in the domain layer, below MCP and below the agent. It holds for Claude, ChatGPT, Genie or a hostile script alike.

## 2. System view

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
  CHAT -- real MCP client, user token --> MCP
  CHAT --> LLM
  MCP --> DOM
  REST --> DOM
  AUTH --> DB
  DOM --> DB
  SIM --> DOM
```

## 3. Stack

| Layer | Choice | Why |
|---|---|---|
| Language | TypeScript, npm workspaces | One language and shared types across all lanes |
| HTTP | Hono on Node 22+ | Fetch-native, which matches the MCP v2 handler |
| MCP | `@modelcontextprotocol/server` 2.x, `createMcpHandler` | Current stable line; stateless |
| Database | Postgres (Neon) with Drizzle; PGlite for fast tests, real Postgres 16 for locking tests | Agents test in parallel without sharing a database, and double-order protection is proven on the real engine |
| Agent | Vercel AI SDK | Streaming, tool calls, easy provider swap |
| LLM | Chosen by eval bake-off, set by env var | Pick on measured success, latency and cost |
| Web | React and Vite, served by the same service | One URL, no CORS |
| Hosting | One always-on container plus Neon | SSE and hidden tests both dislike cold starts |

**Checked on 22 Dec 2026:** in a small spike, one `createMcpHandler` endpoint served both a v1 SDK client (1.32.3) and a v2 client (2.6.0). Per-user bearer identity, output schemas and `isError` results worked, and a request without a token was rejected. Default legacy mode is stateless, so no session store is needed. Not yet tested: Claude Desktop, Cursor and a deployed URL.

## 4. Order flow

```mermaid
sequenceDiagram
  actor U as User
  participant G as Genie
  participant M as MCP server
  participant D as Domain and DB
  U->>G: spicy, under 300, 30 min
  G->>M: search_restaurants
  M->>D: filter by diet, allergens, price, ETA
  D-->>G: safe matches only
  G->>M: add_to_cart, preview_order
  M->>D: recheck guards, snapshot cart hash
  D-->>G: confirmation_id, total, ETA
  G-->>U: preview card, "Shall I order?"
  Note over G: turn ends, place_order is not a model tool
  U->>G: yes
  G->>M: place_order(confirmation_id) sent by code
  M->>D: consume id atomically, recheck guards, create order
  D-->>U: PLACED, then live status over SSE
```

## 5. Design decisions

| # | Decision | Rejected | Reason |
|---|---|---|---|
| D1 | Confirmation is a database row bound to user, cart hash, address and expiry | "Ask before ordering" in the prompt | Prompts can be talked around; a missing row cannot |
| D2 | In Genie, `place_order` is **not given to the model**. Code calls it after a clear "yes" or a button press | Give the model the tool and instruct it | An injected "pre-approved" line has nothing to trigger |
| D3 | Orders above ₹2,000 need two separate `place_order` calls | One boolean flag | A client cannot skip the challenge by setting the flag up front |
| D4 | Genie reaches tools through `/mcp` | Calling the domain directly | Required by the brief, and it exercises the same path the graders use |
| D5 | Descriptions are rebuilt from trusted fields | Regex blocklist, warning tags around raw text, or "ignore instructions" prompts | A blocklist misses new wording. Rebuilding cannot leak |
| D6 | Order status is computed from a stored schedule | Background job per order | Survives restarts, and easy to test with a fake clock |
| D7 | Catalogue held in memory, seeded from Postgres | SQL for every search | 3,000 fixed rows; ETA is per user, so filtering in code is simpler |
| D8 | Extra tools: `update_cart`, `get_profile` | Only the 8 contract tools | Edits are impossible otherwise. The 8 keep their exact contract |

**Honest limit of D1:** for outside clients the server can prove that a preview happened, not that a human read it. We narrow the gap with tool annotations and clear tool descriptions, so clients can prompt the user. Genie closes it fully (D2). Say this openly in the walkthrough.

## 6. Security

- Opaque random tokens, stored only as SHA-256 hashes, revocable.
- Session cookie is httpOnly, Secure, SameSite=Lax. Origin is checked on state-changing requests.
- User id always comes from the token. No tool accepts a user id or a delivery address.
- `/api/eval/token` is public by contract. It only creates isolated empty users, is rate limited, and can be disabled by env var.
- Logs never contain tokens or passwords.

## 7. Failure behaviour

| Failure | Behaviour |
|---|---|
| LLM down or rate limited | Try the fallback provider, then a clear message. Cart is kept |
| Tool error | The model gets the code and hint. Step cap per turn prevents loops |
| Restart mid-order | Status recomputed from the stored schedule |
| SSE drops | Client reconnects and receives the current state first |
| Duplicate "yes" | Second call returns `CONFIRMATION_USED` with the existing order id |
