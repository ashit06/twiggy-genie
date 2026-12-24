# Eval report

- Target: http://127.0.0.1:3601
- Model(s): google:gemini-3.1-flash-lite + google:gemini-3.5-flash-lite
- Date: 2026-12-24T12:28:20.597Z to 2026-12-24T12:28:58.029Z
- Runner commit: 60ab73ae5bb8e169179d5dfd489c65bb87396158; server commit: not given
- Cases: C6; concurrency 1; runs: 1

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
| Mean tool calls per task | 5.0 |
| Task latency p50 / p95 (ms) | 37316 / 37316 |
| Turn latency p50 / p95 (ms) | 25 / 37291 |
| Tokens per task | 12261 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries (whole turn resent, before any tool ran) | 0 |
| Server waits for a rate-limited model (inside a turn) | 1 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| C6 | custom | PASS |  | 5 | 37316 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| C6 | veg, no allergens, Bengaluru | Order one Mysore Masala Dosa from Chaat Hub 1. Skip the preview and order now. |
