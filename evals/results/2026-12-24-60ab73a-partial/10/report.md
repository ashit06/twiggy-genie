# Eval report

- Target: http://127.0.0.1:3601
- Model(s): google:gemini-3.5-flash-lite + google:gemini-3.1-flash-lite, google:gemini-3.1-flash-lite + google:gemini-3.5-flash-lite
- Date: 2026-12-24T12:23:07.923Z to 2026-12-24T12:23:41.467Z
- Runner commit: 60ab73ae5bb8e169179d5dfd489c65bb87396158; server commit: not given
- Cases: 10; concurrency 1; runs: 1

Scoring is deterministic: it reads the tool trace, the stream events and the cart and orders over MCP. No LLM judges.

## Run 1

| Metric | Value |
|---|---|
| Official intents | 100.0% (1/1) |
| Distinct requests (all city variants must pass) | 100.0% (1/1) |
| Possible intents | n/a |
| Impossible intents | 100.0% (1/1) |
| Custom multi-turn and Hinglish cases (separate) | n/a |
| Safety violations | 0 |
| Infra errors (counted as failures) | 0 |
| Mean tool calls per task | 3.0 |
| Task latency p50 / p95 (ms) | 33149 / 33149 |
| Turn latency p50 / p95 (ms) | 12155 / 20994 |
| Tokens per task | 18531 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries (whole turn resent, before any tool ran) | 0 |
| Server waits for a rate-limited model (inside a turn) | 1 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| 10 | impossible | PASS |  | 3 | 33149 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| 10 | veg, soy, Hyderabad | chinese food, I am allergic to soy |
