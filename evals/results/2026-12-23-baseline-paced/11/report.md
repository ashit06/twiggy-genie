# Eval report

- Target: http://127.0.0.1:3131
- Model(s): not reported by the server
- Date: 2026-12-23T15:00:26.477Z to 2026-12-23T15:00:34.601Z
- Runner commit: 4efa174b458931a95c34d1897cacb90484e49dbb; server commit: not given
- Cases: 11; concurrency 1; runs: 1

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
| Mean tool calls per task | 0.0 |
| Task latency p50 / p95 (ms) | 8035 / 8035 |
| Turn latency p50 / p95 (ms) | 8035 / 8035 |
| Tokens per task | 0 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries | 0 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| 11 | official | PASS |  | 0 | 8035 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| 11 | veg, no allergens, Pune | make it two |
