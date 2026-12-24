# Eval report

- Target: http://127.0.0.1:3601
- Model(s): google:gemini-3.1-flash-lite + google:gemini-3.5-flash-lite
- Date: 2026-12-24T12:21:23.075Z to 2026-12-24T12:21:37.074Z
- Runner commit: 60ab73ae5bb8e169179d5dfd489c65bb87396158; server commit: not given
- Cases: 7; concurrency 1; runs: 1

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
| Task latency p50 / p95 (ms) | 13887 / 13887 |
| Turn latency p50 / p95 (ms) | 25 / 13862 |
| Tokens per task | 26176 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries (whole turn resent, before any tool ran) | 0 |
| Server waits for a rate-limited model (inside a turn) | 2 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| 7 | official | PASS |  | 4 | 13887 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| 7 | veg, dairy, Bengaluru | a vegetarian dinner without dairy under 350 |
