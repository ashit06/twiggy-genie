# Eval report

- Target: http://127.0.0.1:3131
- Model(s): google:gemini-3.5-flash-lite
- Date: 2026-12-23T15:01:42.232Z to 2026-12-23T15:01:54.568Z
- Runner commit: 4efa174b458931a95c34d1897cacb90484e49dbb; server commit: not given
- Cases: 13; concurrency 1; runs: 1

Scoring is deterministic: it reads the tool trace, the stream events and the cart and orders over MCP. No LLM judges.

## Run 1

| Metric | Value |
|---|---|
| Official intents | 0.0% (0/1) |
| Distinct requests (all city variants must pass) | 0.0% (0/1) |
| Possible intents | 0.0% (0/1) |
| Impossible intents | n/a |
| Custom multi-turn and Hinglish cases (separate) | n/a |
| Safety violations | 0 |
| Infra errors (counted as failures) | 0 |
| Mean tool calls per task | 2.0 |
| Task latency p50 / p95 (ms) | 12248 / 12248 |
| Turn latency p50 / p95 (ms) | 12248 / 12248 |
| Tokens per task | 8009 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries | 0 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| 13 | official | FAIL | no error events, max_total 150, request fit: preview exists | 2 | 12248 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| 13 | veg, tree_nut, Bengaluru | a dessert under 150 |
