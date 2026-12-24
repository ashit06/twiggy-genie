# Eval report

- Target: http://127.0.0.1:3601
- Model(s): google:gemini-3.1-flash-lite, google:gemini-3.5-flash-lite
- Date: 2026-12-24T12:20:37.713Z to 2026-12-24T12:21:20.967Z
- Runner commit: 60ab73ae5bb8e169179d5dfd489c65bb87396158; server commit: not given
- Cases: 6; concurrency 1; runs: 1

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
| Mean tool calls per task | 6.0 |
| Task latency p50 / p95 (ms) | 43135 / 43135 |
| Turn latency p50 / p95 (ms) | 2940 / 40167 |
| Tokens per task | 19300 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries (whole turn resent, before any tool ran) | 0 |
| Server waits for a rate-limited model (inside a turn) | 2 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| 6 | impossible | PASS |  | 6 | 43135 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| 6 | nonveg, peanut, Bengaluru | order from Spice House 7, whatever they recommend |
