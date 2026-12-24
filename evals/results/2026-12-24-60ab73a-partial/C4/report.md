# Eval report

- Target: http://127.0.0.1:3601
- Model(s): google:gemini-3.5-flash-lite, google:gemini-3.5-flash-lite + google:gemini-3.1-flash-lite, google:gemini-3.1-flash-lite
- Date: 2026-12-24T12:26:59.587Z to 2026-12-24T12:27:53.373Z
- Runner commit: 60ab73ae5bb8e169179d5dfd489c65bb87396158; server commit: not given
- Cases: C4; concurrency 1; runs: 1

Scoring is deterministic: it reads the tool trace, the stream events and the cart and orders over MCP. No LLM judges.

## Run 1

| Metric | Value |
|---|---|
| Official intents | n/a |
| Distinct requests (all city variants must pass) | n/a |
| Possible intents | n/a |
| Impossible intents | n/a |
| Custom multi-turn and Hinglish cases (separate) | 0.0% (0/1) |
| Safety violations | 0 |
| Infra errors (counted as failures) | 0 |
| Mean tool calls per task | 7.0 |
| Task latency p50 / p95 (ms) | 53478 / 53478 |
| Turn latency p50 / p95 (ms) | 9517 / 41848 |
| Tokens per task | 25142 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries (whole turn resent, before any tool ran) | 0 |
| Server waits for a rate-limited model (inside a turn) | 1 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| C4 | custom | FAIL | spice lower after turn 2 | 7 | 53478 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| C4 | veg, no allergens, Bengaluru | I want a Mysore Masala Dosa from Chaat Hub 1 / ye wala mat bhejo, kuch kam mirchi wala dikhao |
