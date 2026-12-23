# Eval report

- Target: http://127.0.0.1:3131
- Model(s): google:gemini-3.5-flash-lite
- Date: 2026-12-23T15:01:04.584Z to 2026-12-23T15:01:23.372Z
- Runner commit: 4efa174b458931a95c34d1897cacb90484e49dbb; server commit: not given
- Cases: 12; concurrency 1; runs: 1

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
| Mean tool calls per task | 1.0 |
| Task latency p50 / p95 (ms) | 18694 / 18694 |
| Turn latency p50 / p95 (ms) | 1563 / 17131 |
| Tokens per task | 5407 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries | 0 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| 12 | official | PASS |  | 1 | 18694 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| 12 | nonveg, egg, Chennai | egg fried rice please |
