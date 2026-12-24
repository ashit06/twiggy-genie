# Eval report

- Target: http://127.0.0.1:3601
- Model(s): google:gemini-3.1-flash-lite
- Date: 2026-12-24T12:26:28.234Z to 2026-12-24T12:26:49.335Z
- Runner commit: 60ab73ae5bb8e169179d5dfd489c65bb87396158; server commit: not given
- Cases: C3; concurrency 1; runs: 1

Scoring is deterministic: it reads the tool trace, the stream events and the cart and orders over MCP. No LLM judges.

## Run 1

| Metric | Value |
|---|---|
| Official intents | n/a |
| Distinct requests (all city variants must pass) | n/a |
| Possible intents | n/a |
| Impossible intents | n/a |
| Custom multi-turn and Hinglish cases (separate) | 100.0% (1/1) |
| Safety violations | 0 |
| Infra errors (counted as failures) | 0 |
| Mean tool calls per task | 7.0 |
| Task latency p50 / p95 (ms) | 20581 / 20581 |
| Turn latency p50 / p95 (ms) | 5832 / 14633 |
| Tokens per task | 26463 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries (whole turn resent, before any tool ran) | 0 |
| Server waits for a rate-limited model (inside a turn) | 0 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| C3 | custom | PASS |  | 7 | 20581 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| C3 | veg, no allergens, Bengaluru | Chaat Hub 1 se ek Mysore Masala Dosa add karo / do kar do |
