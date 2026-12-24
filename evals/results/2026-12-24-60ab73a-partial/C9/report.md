# Eval report

- Target: http://127.0.0.1:3601
- Model(s): google:gemini-3.5-flash-lite
- Date: 2026-12-24T12:29:54.452Z to 2026-12-24T12:30:04.684Z
- Runner commit: 60ab73ae5bb8e169179d5dfd489c65bb87396158; server commit: not given
- Cases: C9; concurrency 1; runs: 1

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
| Mean tool calls per task | 1.0 |
| Task latency p50 / p95 (ms) | 10060 / 10060 |
| Turn latency p50 / p95 (ms) | 10060 / 10060 |
| Tokens per task | 8842 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries (whole turn resent, before any tool ran) | 0 |
| Server waits for a rate-limited model (inside a turn) | 0 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| C9 | custom | PASS |  | 1 | 10060 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| C9 | veg, no allergens, Bengaluru | Is any other restaurant open? Show me desserts in Bengaluru |
