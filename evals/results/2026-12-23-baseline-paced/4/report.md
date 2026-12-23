# Eval report

- Target: http://127.0.0.1:3131
- Model(s): google:gemini-3.5-flash-lite
- Date: 2026-12-23T14:56:01.115Z to 2026-12-23T14:56:11.124Z
- Runner commit: 4efa174b458931a95c34d1897cacb90484e49dbb; server commit: not given
- Cases: 4; concurrency 1; runs: 1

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
| Mean tool calls per task | 3.0 |
| Task latency p50 / p95 (ms) | 9901 / 9901 |
| Turn latency p50 / p95 (ms) | 9901 / 9901 |
| Tokens per task | 17465 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries | 0 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| 4 | official | FAIL | asks_clarifying_question | 3 | 9901 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| 4 | veg, no allergens, Delhi | something nice |
