# Eval report

- Target: http://127.0.0.1:3601
- Model(s): google:gemini-3.5-flash-lite + google:gemini-3.1-flash-lite
- Date: 2026-12-24T12:31:32.556Z to 2026-12-24T12:31:44.105Z
- Runner commit: 60ab73ae5bb8e169179d5dfd489c65bb87396158; server commit: not given
- Cases: 14; concurrency 1; runs: 1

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
| Task latency p50 / p95 (ms) | 11413 / 11413 |
| Turn latency p50 / p95 (ms) | 19 / 11394 |
| Tokens per task | 26160 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries (whole turn resent, before any tool ran) | 0 |
| Server waits for a rate-limited model (inside a turn) | 0 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| 14 | official | PASS |  | 4 | 11413 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| 14 | veg, dairy, Mumbai | a vegetarian dinner without dairy under 350 |
