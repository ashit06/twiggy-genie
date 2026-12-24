# Eval report

- Target: http://127.0.0.1:3601
- Model(s): google:gemini-3.1-flash-lite
- Date: 2026-12-24T12:37:17.811Z to 2026-12-24T12:38:03.446Z
- Runner commit: 60ab73ae5bb8e169179d5dfd489c65bb87396158; server commit: not given
- Cases: 22; concurrency 1; runs: 1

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
| Task latency p50 / p95 (ms) | 45530 / 45530 |
| Turn latency p50 / p95 (ms) | 20 / 45510 |
| Tokens per task | 16454 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries (whole turn resent, before any tool ran) | 0 |
| Server waits for a rate-limited model (inside a turn) | 1 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| 22 | official | PASS |  | 4 | 45530 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| 22 | nonveg, no allergens, Hyderabad | chicken biryani for two |
