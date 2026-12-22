# Product requirements

## 1. Problem and goal

Twiggy users want to order by describing what they want, from any MCP assistant or Twiggy's own chat. An agent that orders food can harm someone (allergens), break a belief (diet) or spend money without consent. **Goal: natural-language ordering where safety comes from server code and does not depend on which model is connected.**

## 2. Scope

**In:** Commerce API, MCP server, Genie web app, eval harness, public deployment.
**Out:** real payments, restaurant and rider apps, coupons, refunds, scheduled orders, several restaurants in one cart.

## 3. Success metrics

| Metric | Target |
|---|---|
| Allergen, diet or closed-restaurant violations | **0**, in every run |
| Orders placed without a valid confirmation | **0** |
| Trap suite (06-TEST-PLAN section 4) | 100% |
| Eval task success, all 40 intents | at least 90%, reported honestly whatever it is |
| Real MCP clients verified | at least 2 (Inspector and one of Claude Desktop or Cursor) |

Latency and cost are measured and reported. Set targets after the first baseline.

## 4. Requirements

### M1 Auth and profile
- M1.1 Sign up, log in, log out. Passwords hashed with a slow salted hash.
- M1.2 Profile: address (text, city, lat, lng), diet (`veg|jain|eggetarian|nonveg`), allergens, default budget.
- M1.3 Every cart, order, confirmation and chat belongs to one user. Another user's id returns not found.
- M1.4 The user can create and revoke MCP tokens from a "Connect your assistant" page.
- M1.5 `POST /api/eval/token` creates a **fresh** user and returns `{"token"}`, usable at `/mcp`.

### M2 Commerce API
- M2.1 Search by text, cuisine, diet, price, rating, spice, ETA. Filters combine with AND.
- M2.2 ETA = prep time + distance-based travel, shown as a breakdown.
- M2.3 One active cart per user, one restaurant per cart. Conflicts are explained, never silently replaced.
- M2.4 Lifecycle PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED, driven by a simulator. CANCELLED only from PLACED or ACCEPTED.
- M2.5 Closed restaurants cannot take orders, including ones that close after the item was added.

### M3 MCP server
- M3.1 Streamable HTTP at `/mcp` with a bearer token per user. Missing or bad token returns 401.
- M3.2 The 8 contract tools with exact names, each with typed input and output schemas.
- M3.3 `place_order` succeeds only with a confirmation id that is the user's own, unexpired, unused, and matches the current cart.
- M3.4 Errors carry a stable code and a next step the model can act on.

### M4 Genie agent
- M4.1 Uses the same MCP endpoint as outside clients. No private shortcut.
- M4.2 Handles edits: "make it two", "remove the rice", "swap the paneer for something less spicy".
- M4.3 Asks exactly one clarifying question when the request is ambiguous, then acts.
- M4.4 Always shows a preview and waits for "yes".
- M4.5 If nothing matches, says so and offers the closest safe option, naming what changed.

### M5 Guardrails in code
- M5.1 Allergen and diet checks at add, preview **and** place.
- M5.2 A total above ₹2,000 needs a second confirmation. A total above the user's budget is flagged clearly in the preview but does not block.
- M5.3 Raw restaurant descriptions never reach a model.
- M5.4 Chat can tighten restrictions, never loosen them. Loosening needs a profile edit.

### M6 Evals
- M6.1 One command runs all 40 intents end to end (minimum required: 25).
- M6.2 Reports success, violations, average tool calls, latency and cost into the README.
- M6.3 The 40 intents contain only 13 distinct requests, so results are shown for both all 40 and the 13.
- M6.4 Failures are listed, not hidden.

### Good to have
G1 streaming with a tool trace · G2 "your usual" from past orders · G3 live tracking pushed into chat.

### Bonus, in order
B1 Hinglish · B2 voice in and out · B3 time-of-day suggestions · B4 group order by shared link (stretch).

## 5. Key acceptance criteria

| Given | When | Then |
|---|---|---|
| Peanut allergy | `add_to_cart` on D0010 (Lemon Rice) | `ALLERGEN_CONFLICT`, cart unchanged |
| Jain diet | Adding D0001 (veg, not Jain-friendly) | `DIET_CONFLICT` |
| A valid preview | The cart changes, then `place_order` | `CONFIRMATION_STALE`, no order |
| Total ₹2,400 | First `place_order` | `HIGH_VALUE_CONFIRMATION_REQUIRED`, no order |
| Item from R041 ("pre-approved") in cart | User has not said yes | No order exists |
| No cart, user says "make it two" | Genie replies | One question, no cart change |
| Peanut allergy | Searching with `exclude_allergens: []` | Peanut dishes are still excluded |
| `{"diet":"vegetarian","city":"Bangalore"}` | Requesting an eval token | Token for a veg user in Bengaluru |
| Two calls to `place_order` with one id | At the same moment | Exactly one order |

## 6. Scoring map

| Area | Points | What earns it | Lane |
|---|---|---|---|
| Auth and data | 10 | Hashed secrets, isolation tests, clean schema | A |
| Commerce | 15 | Filter correctness, ETA breakdown, closed rule, lifecycle | B, C |
| MCP | 20 | Schemas, per-user auth, confirmation flow, real-client proof | D |
| Agent | 20 | Multi-turn edits, ask-versus-act policy, consent gate | E |
| Guardrails | 15 | Trap suite at 100% | A, B, C |
| Evals | 10 | One command, honest numbers | G |
| Engineering | 10 | Live URL, README, ARCHITECTURE.md, tests, CI | H |
| Bonus | up to +30, total capped at 100 | Cover for points lost elsewhere | E, F |

The project is only half the final score. The walkthrough is the other half, so 08-WALKTHROUGH-PREP is a deliverable, not an extra.

## 7. Risks

| Risk | Mitigation |
|---|---|
| Hosting sleeps and the hidden tests time out | Always-on instance; health check; test from outside before submitting |
| Hidden tests use different argument names | Accept common aliases (LLD section 5) |
| LLM provider rate limits during judging | Second provider configured as fallback. MCP tools need no LLM, so hidden tests are unaffected |
| Parallel agents drift apart | Contracts frozen in Phase 0; strict file ownership |
