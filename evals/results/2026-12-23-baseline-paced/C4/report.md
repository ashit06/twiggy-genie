# Eval report

- Target: http://127.0.0.1:3131
- Model(s): google:gemini-3.5-flash-lite
- Date: 2026-12-23T15:04:14.885Z to 2026-12-23T15:05:01.949Z
- Runner commit: 4efa174b458931a95c34d1897cacb90484e49dbb; server commit: not given
- Cases: C4; concurrency 1; runs: 1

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
| Mean tool calls per task | 10.0 |
| Task latency p50 / p95 (ms) | 46927 / 46927 |
| Turn latency p50 / p95 (ms) | 23363 / 23534 |
| Tokens per task | 36956 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries | 0 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| C4 | custom | PASS |  | 10 | 46927 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| C4 | veg, no allergens, Bengaluru | I want a Mysore Masala Dosa from Chaat Hub 1 / ye wala mat bhejo, kuch kam mirchi wala dikhao |
