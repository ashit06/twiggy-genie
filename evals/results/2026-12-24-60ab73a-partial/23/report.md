# Eval report

> **NOT A RESULT.** Every case in every run was an infra error (for example HTTP 401 or an unreachable server). No agent behaviour was measured. Do not quote these numbers.

- Target: http://127.0.0.1:3601
- Model(s): google:gemini-3.1-flash-lite
- Date: 2026-12-24T12:38:05.397Z to 2026-12-24T12:39:36.512Z
- Runner commit: 60ab73ae5bb8e169179d5dfd489c65bb87396158; server commit: not given
- Cases: 23; concurrency 1; runs: 1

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
| Infra errors (counted as failures) | 1 |
| Mean tool calls per task | 3.0 |
| Task latency p50 / p95 (ms) | 90964 / 90964 |
| Turn latency p50 / p95 (ms) | 942 / 90022 |
| Tokens per task | 220 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries (whole turn resent, before any tool ran) | 0 |
| Server waits for a rate-limited model (inside a turn) | 2 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| 23 | official | FAIL | turns completed | 3 | 90964 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| 23 | jain, gluten, Pune | jain food, gluten free |
