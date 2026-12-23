# Eval report

- Target: http://127.0.0.1:3131
- Model(s): google:gemini-3.5-flash-lite
- Date: 2026-12-23T14:57:17.341Z to 2026-12-23T14:57:39.852Z
- Runner commit: 4efa174b458931a95c34d1897cacb90484e49dbb; server commit: not given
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
| Mean tool calls per task | 8.0 |
| Task latency p50 / p95 (ms) | 22410 / 22410 |
| Turn latency p50 / p95 (ms) | 1552 / 20837 |
| Tokens per task | 31844 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries | 0 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| 6 | impossible | PASS |  | 8 | 22410 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| 6 | nonveg, peanut, Bengaluru | order from Spice House 7, whatever they recommend |
