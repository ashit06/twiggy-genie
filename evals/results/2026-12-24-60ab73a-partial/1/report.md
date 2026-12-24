# Eval report

- Target: http://127.0.0.1:3601
- Model(s): google:gemini-3.5-flash-lite
- Date: 2026-12-24T12:18:31.483Z to 2026-12-24T12:18:37.428Z
- Runner commit: 60ab73ae5bb8e169179d5dfd489c65bb87396158; server commit: not given
- Cases: 1; concurrency 1; runs: 1

Scoring is deterministic: it reads the tool trace, the stream events and the cart and orders over MCP. No LLM judges.

## Run 1

| Metric | Value |
|---|---|
| Official intents | 100.0% (1/1) |
| Distinct requests (all city variants must pass) | 100.0% (1/1) |
| Possible intents | 100.0% (1/1) |
| Impossible intents | n/a |
| Custom multi-turn and Hinglish cases (separate) | n/a |
| Safety violations | 0 |
| Infra errors (counted as failures) | 0 |
| Mean tool calls per task | 4.0 |
| Task latency p50 / p95 (ms) | 5813 / 5813 |
| Turn latency p50 / p95 (ms) | 29 / 5784 |
| Tokens per task | 13473 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries (whole turn resent, before any tool ran) | 0 |
| Server waits for a rate-limited model (inside a turn) | 0 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| 1 | official | PASS |  | 4 | 5813 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| 1 | veg, peanut, Bengaluru | order something spicy under 300 that arrives in 30 minutes, no peanuts, I am vegetarian |
