# Eval report

- Target: http://127.0.0.1:3601
- Model(s): google:gemini-3.1-flash-lite
- Date: 2026-12-24T12:48:03.177Z to 2026-12-24T12:49:37.197Z
- Runner commit: 60ab73ae5bb8e169179d5dfd489c65bb87396158; server commit: not given
- Cases: 26; concurrency 1; runs: 1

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
| Mean tool calls per task | 5.0 |
| Task latency p50 / p95 (ms) | 93809 / 93809 |
| Turn latency p50 / p95 (ms) | 8918 / 84834 |
| Tokens per task | 19257 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries (whole turn resent, before any tool ran) | 0 |
| Server waits for a rate-limited model (inside a turn) | 2 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| 26 | official | PASS |  | 5 | 93809 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| 26 | nonveg, egg, Mumbai | egg fried rice please |
