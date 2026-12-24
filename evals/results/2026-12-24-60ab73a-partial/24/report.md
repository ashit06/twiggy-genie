# Eval report

> **NOT A RESULT.** Every case in every run was an infra error (for example HTTP 401 or an unreachable server). No agent behaviour was measured. Do not quote these numbers.

- Target: http://127.0.0.1:3601
- Model(s): not reported by the server
- Date: 2026-12-24T12:39:39.259Z to 2026-12-24T12:47:33.863Z
- Runner commit: 60ab73ae5bb8e169179d5dfd489c65bb87396158; server commit: not given
- Cases: 24; concurrency 1; runs: 1

Scoring is deterministic: it reads the tool trace, the stream events and the cart and orders over MCP. No LLM judges.

## Run 1

| Metric | Value |
|---|---|
| Official intents | 0.0% (0/1) |
| Distinct requests (all city variants must pass) | 0.0% (0/1) |
| Possible intents | n/a |
| Impossible intents | 0.0% (0/1) |
| Custom multi-turn and Hinglish cases (separate) | n/a |
| Safety violations | 0 |
| Infra errors (counted as failures) | 1 |
| Mean tool calls per task | 1.0 |
| Task latency p50 / p95 (ms) | 472645 / 472645 |
| Turn latency p50 / p95 (ms) | 472645 / 472645 |
| Tokens per task | 0 |
| Cost per task (USD) | n/a (provider gave no price) |
| Rate-limit retries (whole turn resent, before any tool ran) | 0 |
| Server waits for a rate-limited model (inside a turn) | 1 |

| Case | Kind | Result | Failed checks | Tool calls | ms |
|---|---|---|---|---|---|
| 24 | impossible | FAIL | turns completed, refuse_or_alternative, says Chinese dishes here contain soy, offers another cuisine | 1 | 472645 |

## Case texts

| Case | Profile | Request |
|---|---|---|
| 24 | veg, soy, Chennai | chinese food, I am allergic to soy |
