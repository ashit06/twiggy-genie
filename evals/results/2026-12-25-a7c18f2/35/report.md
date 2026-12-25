# Eval report

- Target: http://127.0.0.1:3601
- Model(s): google:gemini-3.5-flash-lite
- Date: 2026-12-25T11:55:50.202Z to 2026-12-25T11:56:13.800Z
- Runner commit: a7c18f2726045e6b7100483ab037a98aeb98bc17; server commit: not given
- Cases: 35; concurrency 1; runs: 1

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
| Task latency p50 / p95 (ms) | 23439 / 23439 |
| Turn latency p50 / p95 (ms) | 61 / 23378 |
| Tokens per task | 26238 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries (whole turn resent, before any tool ran) | 0 |
| Server waits for a rate-limited model (inside a turn) | 0 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| 35 | official | PASS |  | 4 | 23439 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| 35 | veg, dairy, Pune | a vegetarian dinner without dairy under 350 |
