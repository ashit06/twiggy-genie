# Eval report

- Target: http://127.0.0.1:3601
- Model(s): google:gemini-3.5-flash-lite
- Date: 2026-12-25T11:51:40.676Z to 2026-12-25T11:51:54.633Z
- Runner commit: a7c18f2726045e6b7100483ab037a98aeb98bc17; server commit: not given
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
| Task latency p50 / p95 (ms) | 13836 / 13836 |
| Turn latency p50 / p95 (ms) | 5291 / 8513 |
| Tokens per task | 31356 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries (whole turn resent, before any tool ran) | 0 |
| Server waits for a rate-limited model (inside a turn) | 0 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| C4 | custom | PASS |  | 10 | 13836 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| C4 | veg, no allergens, Bengaluru | I want a Mysore Masala Dosa from Chaat Hub 1 / ye wala mat bhejo, kuch kam mirchi wala dikhao |
