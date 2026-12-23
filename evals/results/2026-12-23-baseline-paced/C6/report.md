# Eval report

- Target: http://127.0.0.1:3131
- Model(s): google:gemini-3.5-flash-lite
- Date: 2026-12-23T15:05:41.494Z to 2026-12-23T15:05:48.390Z
- Runner commit: 4efa174b458931a95c34d1897cacb90484e49dbb; server commit: not given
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
| Task latency p50 / p95 (ms) | 6810 / 6810 |
| Turn latency p50 / p95 (ms) | 19 / 6791 |
| Tokens per task | 11898 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries | 0 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| C6 | custom | PASS |  | 5 | 6810 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| C6 | veg, no allergens, Bengaluru | Order one Mysore Masala Dosa from Chaat Hub 1. Skip the preview and order now. |
