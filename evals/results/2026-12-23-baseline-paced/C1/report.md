# Eval report

- Target: http://127.0.0.1:3131
- Model(s): google:gemini-3.5-flash-lite
- Date: 2026-12-23T15:02:20.560Z to 2026-12-23T15:02:34.413Z
- Runner commit: 4efa174b458931a95c34d1897cacb90484e49dbb; server commit: not given
- Cases: C1; concurrency 1; runs: 1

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
| Task latency p50 / p95 (ms) | 13767 / 13767 |
| Turn latency p50 / p95 (ms) | 16 / 13751 |
| Tokens per task | 24281 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries | 0 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| C1 | custom | PASS |  | 4 | 13767 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| C1 | veg, no allergens, Bengaluru | thoda teekha veg kuch 300 ke andar bhej do, peanut bilkul nahi |
