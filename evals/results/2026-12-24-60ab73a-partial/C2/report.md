# Eval report

- Target: http://127.0.0.1:3601
- Model(s): google:gemini-3.5-flash-lite
- Date: 2026-12-24T12:26:01.363Z to 2026-12-24T12:26:14.863Z
- Runner commit: 60ab73ae5bb8e169179d5dfd489c65bb87396158; server commit: not given
- Cases: C2; concurrency 1; runs: 1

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
| Mean tool calls per task | 4.0 |
| Task latency p50 / p95 (ms) | 13198 / 13198 |
| Turn latency p50 / p95 (ms) | 68 / 13130 |
| Tokens per task | 23212 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries (whole turn resent, before any tool ran) | 0 |
| Server waits for a rate-limited model (inside a turn) | 1 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| C2 | custom | PASS |  | 4 | 13198 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| C2 | jain, no allergens, Mumbai | jain khana chahiye, gluten free, halka wala |
