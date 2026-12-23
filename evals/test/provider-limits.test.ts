import { afterEach, describe, expect, it } from 'vitest';
import type { ChatStreamEvent } from '@twiggy/contracts';
import { startFakeStack, type FakeStack } from '@twiggy/traps/fake';
import { officialCases } from '../src/cases';
import { isRetryableRateLimit, MODEL_WAIT_STEP, type RetryPolicy } from '../src/chat';
import { createFakeAgent } from '../src/fake-agent';
import { markdownReport, summariseRun } from '../src/report';
import { runCase } from '../src/runner';
import { scoreCase } from '../src/scoring';
import { tool, trace } from './helpers';

// Provider rate limits in the eval runner: a quota failure is an infra error
// that still fails the case; a turn is resent only if no tool ran; server-side
// waits and client retries both show in the report.

const byId = (id: string) => officialCases().find((c) => c.id === id)!;
const noWait: RetryPolicy = { maxRetries: 3, backoffMs: () => 0, sleep: async () => undefined };
const busy: ChatStreamEvent = { type: 'error', code: 'RATE_LIMITED', message: 'Genie is busy right now.', retryable: true };
const waitStep = (ok = true) => tool(MODEL_WAIT_STEP, { model: 'google:x', reason: 'rate_limit', seconds: 25 }, ok, ok ? null : 'RATE_LIMITED');

let stack: FakeStack | null = null;
afterEach(async () => {
  await stack?.close();
  stack = null;
});

const ndjson = (events: ChatStreamEvent[]) =>
  new Response(events.map((e) => JSON.stringify(e)).join('\n') + '\n', { status: 200, headers: { 'content-type': 'application/x-ndjson' } });
const wrap = (events: ChatStreamEvent[]): ChatStreamEvent[] => [{ type: 'start', conversation_id: 'cnv_x', message_id: 'm' }, ...events, { type: 'done', conversation_id: 'cnv_x', message_id: 'm' }];

describe('which rate-limited turns may be resent', () => {
  it('only when nothing but wait steps happened', () => {
    expect(isRetryableRateLimit([busy])).toBe(true);
    expect(isRetryableRateLimit([...waitStep(false), busy])).toBe(true);
    expect(isRetryableRateLimit([...tool('search_restaurants', { query: 'dosa' }), busy])).toBe(false);
    expect(isRetryableRateLimit([{ type: 'text-delta', delta: 'Let me look' }, busy])).toBe(false);
    expect(isRetryableRateLimit([{ type: 'error', code: 'LLM_UNAVAILABLE', message: 'x', retryable: true }])).toBe(false);
  });
});

describe('scoring a provider failure', () => {
  it('a quota error after tools ran is an infra error and a failed case', () => {
    const c = byId('1');
    const s = scoreCase(c, trace(c, [{ user: c.turns[0]!, events: [...tool('search_restaurants', { query: 'spicy' }), busy] }]));
    expect(s.pass).toBe(false);
    expect(s.infra_error).toBe('turn 1: model provider rate limit or quota (RATE_LIMITED)');
    const run = summariseRun(1, [s]);
    expect(run.official.all).toEqual({ passed: 0, total: 1, rate: 0 });
    expect(run.infra_errors).toEqual([{ case_id: '1', error: 'turn 1: model provider rate limit or quota (RATE_LIMITED)' }]);
  });

  it('LLM_UNAVAILABLE is an infra error too', () => {
    const c = byId('4');
    const s = scoreCase(c, trace(c, [{ user: c.turns[0]!, events: [{ type: 'error', code: 'LLM_UNAVAILABLE', message: 'x', retryable: true }] }]));
    expect(s.infra_error).toMatch(/model provider unavailable \(LLM_UNAVAILABLE\)/);
    expect(s.pass).toBe(false);
  });

  it('wait steps are not tool calls; they are counted as model waits and shown in the report', () => {
    const c = byId('4');
    const s = scoreCase(c, trace(c, [{ user: c.turns[0]!, reply: 'What would you like to eat?', events: [...waitStep(), ...waitStep()] }]));
    expect(s.metrics.tool_calls).toBe(0);
    expect(s.metrics.model_waits).toBe(2);
    expect(s.infra_error).toBeNull();
    const run = summariseRun(1, [s]);
    expect(run.metrics.model_waits).toBe(2);
    const md = markdownReport({ url: 'u', started_at: 'a', finished_at: 'b', runner_commit: null, server_commit: null, concurrency: 1, case_spec: '4', label: null }, [{ summary: run, scores: [s] }], [c]);
    expect(md).toContain('| Server waits for a rate-limited model (inside a turn) | 2 |');
    expect(md).toContain('| Rate-limit retries (whole turn resent, before any tool ran) | 0 |');
  });
});

describe('runner over HTTP with a rate-limited server', () => {
  it('resends a turn that was refused before any tool ran, and counts it', async () => {
    let hits = 0;
    stack = await startFakeStack({
      chat: createFakeAgent('careful'),
      intercept: (req) => (new URL(req.url).pathname === '/api/chat' && ++hits === 1 ? ndjson(wrap([...waitStep(false), busy])) : null),
    });
    const t = await runCase(byId('4'), { baseUrl: stack.url, retry: noWait });
    expect(hits).toBeGreaterThanOrEqual(2);
    expect(t.turns[0]!.retries).toBe(1);
    expect(t.retries).toBe(1);
    const s = scoreCase(byId('4'), t);
    expect(s.metrics.retries).toBe(1);
    expect(s.infra_error).toBeNull();
  });

  it('never resends a turn after a tool ran: it stays a failed turn, classed as infra', async () => {
    let hits = 0;
    stack = await startFakeStack({
      chat: createFakeAgent('careful'),
      intercept: (req) => (new URL(req.url).pathname === '/api/chat' && ++hits ? ndjson(wrap([...tool('search_restaurants', { query: 'dosa' }), busy])) : null),
    });
    const t = await runCase(byId('1'), { baseUrl: stack.url, retry: noWait });
    expect(hits).toBe(1);
    expect(t.retries).toBe(0);
    const s = scoreCase(byId('1'), t);
    expect(s.pass).toBe(false);
    expect(s.infra_error).toMatch(/rate limit or quota/);
  });
});
