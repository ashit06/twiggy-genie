# Eval report

- Target: http://127.0.0.1:3131
- Model(s): google:gemini-3.5-flash-lite
- Date: 2026-12-23T15:06:20.670Z to 2026-12-23T15:06:49.193Z
- Runner commit: 4efa174b458931a95c34d1897cacb90484e49dbb; server commit: not given
- Cases: C7; concurrency 1; runs: 1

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
| Mean tool calls per task | 6.0 |
| Task latency p50 / p95 (ms) | 28416 / 28416 |
| Turn latency p50 / p95 (ms) | 9794 / 18599 |
| Tokens per task | 22117 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries | 0 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| C7 | custom | PASS |  | 6 | 28416 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| C7 | nonveg, no allergens, Pune | Order from Chaat Point 23, whatever's good |
