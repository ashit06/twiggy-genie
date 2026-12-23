import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { APICallError, generateText, streamText } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { createGoogle } from '@ai-sdk/google';
import type { V4CallOptions, V4StreamPart } from './mock-model';
import type { ResolvedModel } from './providers';
import { googleBody, quota429 } from './testing';
import { adaptPromptForModel, isModelBusy, ModelRouter, SKIP_THOUGHT_SIGNATURE, type WaitNotice } from './resilient-model';

// Per-call resilience with mock models and fake timers. No network: the
// Gemini case at the end runs the real @ai-sdk/google provider over a fake fetch.

const usage = { inputTokens: { total: 3, noCache: 3, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 2, text: 2, reasoning: undefined } };

type Behaviour = 'text' | 'tool' | { throw: unknown } | { errorPart: unknown } | { textThenError: unknown };

/** A model that follows `plan` one call at a time ('text' once the plan runs out). */
function planned(label: string, plan: Behaviour[]) {
  let i = 0;
  const calls: V4CallOptions[] = [];
  const model = new MockLanguageModelV4({
    provider: 'mock',
    modelId: label,
    doStream: async (options) => {
      calls.push(options as V4CallOptions);
      const b = plan[i++] ?? 'text';
      if (typeof b === 'object' && 'throw' in b) throw b.throw;
      const parts: V4StreamPart[] = [{ type: 'stream-start', warnings: [] }, { type: 'response-metadata', id: `r_${label}` }];
      if (typeof b === 'object' && 'errorPart' in b) parts.push({ type: 'error', error: b.errorPart });
      else if (b === 'tool') {
        parts.push({ type: 'tool-call', toolCallId: `${label}_call_${i}`, toolName: 'lookup', input: '{}', providerMetadata: { google: { thoughtSignature: `sig-${label}` } } });
        parts.push({ type: 'finish', usage, finishReason: { unified: 'tool-calls', raw: 'tool_calls' } });
      } else {
        parts.push({ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: `hello from ${label}` });
        if (typeof b === 'object' && 'textThenError' in b) parts.push({ type: 'error', error: b.textThenError });
        else parts.push({ type: 'text-end', id: 't' }, { type: 'finish', usage, finishReason: { unified: 'stop', raw: 'stop' } });
      }
      return { stream: new ReadableStream<V4StreamPart>({ start: (c) => { for (const p of parts) c.enqueue(p); c.close(); } }) };
    },
    doGenerate: async (options) => {
      calls.push(options as V4CallOptions);
      const b = plan[i++] ?? 'text';
      if (typeof b === 'object' && 'throw' in b) throw b.throw;
      return { content: [{ type: 'text', text: `{"from":"${label}"}` }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] };
    },
  });
  const resolved: ResolvedModel = { provider: 'mock', label, model };
  return { resolved, calls, count: () => calls.length };
}

async function streamAll(model: Parameters<typeof streamText>[0]['model'], opts: { abortSignal?: AbortSignal } = {}) {
  let text = '';
  let error: unknown = null;
  const result = streamText({ model, prompt: 'hi', maxRetries: 0, onError: () => undefined, ...opts });
  for await (const p of result.fullStream) {
    if (p.type === 'text-delta') text += p.text;
    if (p.type === 'error') error = p.error;
  }
  return { text, error };
}

/** Run `fn` while fake time moves forward in 1 s steps, until it settles. */
async function withTime<T>(fn: () => Promise<T>, maxMs = 300_000): Promise<{ value: T; elapsed: number }> {
  const t0 = Date.now();
  let done = false;
  const p = fn().finally(() => (done = true));
  for (let t = 0; !done && t < maxMs; t += 1000) await vi.advanceTimersByTimeAsync(1000);
  return { value: await p, elapsed: Date.now() - t0 };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('one model call', () => {
  it('a 429 before output goes straight to a free fallback, and the next call skips the cooling primary', async () => {
    const a = planned('google:a', [{ throw: quota429('25s') }]);
    const b = planned('google:b', []);
    const log = vi.fn();
    const router = new ModelRouter([a.resolved, b.resolved], { log });
    const served: string[] = [];
    const waits: WaitNotice[] = [];
    const model = router.model({ onServed: (m) => served.push(m.label), onWait: (n) => void waits.push(n) });

    const t0 = Date.now();
    const first = await streamAll(model);
    expect(first).toEqual({ text: 'hello from google:b', error: null });
    expect(Date.now() - t0).toBe(0); // no wait at all
    expect(waits).toEqual([]);
    expect(router.coolingFor('google:a')).toBe(25_000);

    const second = await streamAll(model);
    expect(second.text).toBe('hello from google:b');
    expect(a.count()).toBe(1); // the cooling primary was not asked again
    expect(served).toEqual(['google:b', 'google:b']);

    // After the cooldown the primary is preferred again.
    await vi.advanceTimersByTimeAsync(25_000);
    expect((await streamAll(model)).text).toBe('hello from google:a');
    expect(log).toHaveBeenCalledWith('model call failed', expect.objectContaining({ model: 'google:a', status: 429, quota_id: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier', retry_delay_ms: 25_000 }));
  });

  it('with no free model it waits the server retry delay, tells the caller, then retries', async () => {
    const a = planned('google:a', [{ throw: quota429('25s') }]);
    const router = new ModelRouter([a.resolved], { maxWaitMs: 45_000 });
    const notices: WaitNotice[] = [];
    const ends: { ok: boolean; waitedMs: number }[] = [];
    const model = router.model({ onWait: (n) => (notices.push(n), (e) => ends.push(e)) });
    const { value, elapsed } = await withTime(() => streamAll(model));
    expect(value).toEqual({ text: 'hello from google:a', error: null });
    expect(notices).toEqual([{ model: 'google:a', reason: 'rate_limit', ms: 25_000 }]);
    expect(ends).toEqual([{ ok: true, waitedMs: 25_000 }]);
    expect(elapsed).toBeGreaterThanOrEqual(25_000);
    expect(elapsed).toBeLessThan(30_000);
    expect(a.count()).toBe(2);
  });

  it('a delay beyond the wait budget fails at once with ModelBusyError (no pointless wait)', async () => {
    const a = planned('google:a', [{ throw: quota429('37s') }]);
    const b = planned('google:b', [{ throw: quota429('50s') }]);
    const router = new ModelRouter([a.resolved, b.resolved], { maxWaitMs: 30_000 });
    const t0 = Date.now();
    const { error } = await streamAll(router.model());
    expect(isModelBusy(error)).toBe(true);
    expect((error as { retryAfterMs: number }).retryAfterMs).toBe(37_000);
    expect(Date.now() - t0).toBe(0);
    expect(a.count() + b.count()).toBe(2);
  });

  it('the wait budget is per turn: a second wait that would overrun it gives up', async () => {
    const a = planned('google:a', [{ throw: quota429('20s') }, 'text', { throw: quota429('20s') }]);
    const router = new ModelRouter([a.resolved], { maxWaitMs: 30_000 });
    const model = router.model();
    const first = await withTime(() => streamAll(model));
    expect(first.value.text).toBe('hello from google:a');
    const second = await withTime(() => streamAll(model));
    expect(isModelBusy(second.value.error)).toBe(true);
    expect(second.elapsed).toBeLessThan(2000);
  });

  it('an error after output started is passed through and never replayed', async () => {
    const a = planned('google:a', [{ textThenError: quota429('1s') }]);
    const b = planned('google:b', []);
    const router = new ModelRouter([a.resolved, b.resolved]);
    const r = await streamAll(router.model());
    expect(r.text).toBe('hello from google:a');
    expect(APICallError.isInstance(r.error)).toBe(true);
    expect(a.count()).toBe(1);
    expect(b.count()).toBe(0);
  });

  it('a rate-limit error part in the stream before any output is retried on the fallback', async () => {
    // Shape of the Google provider stream error (createProviderStreamError).
    const streamError = { message: 'Resource exhausted', type: 'RESOURCE_EXHAUSTED', code: 429, statusCode: 429, isRetryable: true, data: googleBody('12s').error };
    const a = planned('google:a', [{ errorPart: streamError }]);
    const b = planned('google:b', []);
    const router = new ModelRouter([a.resolved, b.resolved]);
    const r = await streamAll(router.model());
    expect(r).toEqual({ text: 'hello from google:b', error: null });
    expect(router.coolingFor('google:a')).toBe(12_000);
  });

  it('503 overload without a delay cools down briefly; a non-retryable error tries the other model once', async () => {
    const overloaded = new APICallError({ message: 'overloaded', url: 'x', requestBodyValues: {}, statusCode: 503 });
    const a = planned('a', [{ throw: overloaded }]);
    const b = planned('b', []);
    const router = new ModelRouter([a.resolved, b.resolved]);
    expect((await streamAll(router.model())).text).toBe('hello from b');
    expect(router.coolingFor('a')).toBe(3000);

    const bad = new APICallError({ message: 'bad key', url: 'x', requestBodyValues: {}, statusCode: 401 });
    const c = planned('c', [{ throw: bad }]);
    const d = planned('d', [{ throw: bad }]);
    const r2 = new ModelRouter([c.resolved, d.resolved]);
    const out = await streamAll(r2.model());
    expect(APICallError.isInstance(out.error)).toBe(true);
    expect(c.count() + d.count()).toBe(2);
    expect(r2.coolingFor('c')).toBe(0);
  });

  it('a per-day quota cools the model for at least ten minutes', async () => {
    const a = planned('a', [{ throw: quota429('20s', 'GenerateRequestsPerDayPerProjectPerModel-FreeTier') }]);
    const b = planned('b', []);
    const router = new ModelRouter([a.resolved, b.resolved]);
    await streamAll(router.model());
    expect(router.coolingFor('a')).toBe(600_000);
  });

  it('an abort ends the wait at once', async () => {
    const a = planned('a', [{ throw: quota429('30s') }]);
    const router = new ModelRouter([a.resolved]);
    const ctrl = new AbortController();
    const p = streamAll(router.model(), { abortSignal: ctrl.signal });
    await vi.advanceTimersByTimeAsync(2000);
    ctrl.abort(new Error('client went away'));
    const r = await withTime(() => p);
    expect(r.elapsed).toBeLessThan(2000);
    expect(isModelBusy(r.value.error)).toBe(false);
    expect(r.value.text).toBe('');
    expect(a.count()).toBe(1);
  });

  it('generateText (extraction) with maxWaitMs 0 uses a free fallback, or fails at once', async () => {
    const a = planned('a', [{ throw: quota429('25s') }]);
    const b = planned('b', ['text', { throw: quota429('25s') }]);
    const router = new ModelRouter([a.resolved, b.resolved]);
    const r = await generateText({ model: router.model({ maxWaitMs: 0 }), prompt: 'x', maxRetries: 0 });
    expect(r.text).toBe('{"from":"b"}');
    // a is cooling, so the next call goes to b only; b hits its limit and nothing waits.
    await expect(generateText({ model: router.model({ maxWaitMs: 0 }), prompt: 'x', maxRetries: 0 })).rejects.toSatisfy(isModelBusy);
    expect([a.count(), b.count()]).toEqual([1, 2]);
    // Both cooling now: a third call fails without sending any request.
    await expect(generateText({ model: router.model({ maxWaitMs: 0 }), prompt: 'x', maxRetries: 0 })).rejects.toSatisfy(isModelBusy);
    expect([a.count(), b.count()]).toEqual([1, 2]);
  });
});

describe('pacing (LLM_MAX_RPM)', () => {
  it('holds a call until the window has room, and refuses one that would wait past the budget', async () => {
    const a = planned('a', []);
    const router = new ModelRouter([a.resolved], { maxRpm: 2, maxWaitMs: 45_000 });
    const waits: WaitNotice[] = [];
    const model = () => router.model({ onWait: (n) => void waits.push(n) });
    await streamAll(model());
    await vi.advanceTimersByTimeAsync(20_000);
    await streamAll(model());
    // Window full until t=60 s: the third call waits 40 s.
    const third = await withTime(() => streamAll(model()));
    expect(third.value.text).toBe('hello from a');
    expect(waits).toEqual([{ model: 'a', reason: 'pacing', ms: 40_000 }]);
    expect(third.elapsed).toBeGreaterThanOrEqual(40_000);
    // Grants now at 20 s and 60 s: the next slot is 20 s away, so a caller with a 10 s budget is refused at once.
    const t0 = Date.now();
    const refused = await streamAll(router.model({ maxWaitMs: 10_000 }));
    expect(isModelBusy(refused.error)).toBe(true);
    expect(Date.now() - t0).toBe(0);
  });

  it('a paced primary hands the call to the fallback instead of waiting', async () => {
    const a = planned('a', []);
    const b = planned('b', []);
    const router = new ModelRouter([a.resolved, b.resolved], { maxRpm: 1 });
    expect((await streamAll(router.model())).text).toBe('hello from a');
    expect((await streamAll(router.model())).text).toBe('hello from b');
  });
});

describe('switching model between steps (Gemini thought signatures)', () => {
  it('replaces a signature made by another model with the documented sentinel, and keeps its own', () => {
    const prompt = [
      { role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] },
      {
        role: 'assistant' as const,
        content: [
          { type: 'reasoning' as const, text: 'thinking', providerOptions: { google: { thoughtSignature: 'sig-A-r' } } },
          { type: 'tool-call' as const, toolCallId: 'c1', toolName: 'lookup', input: {}, providerOptions: { google: { thoughtSignature: 'sig-A' } } },
        ],
      },
    ];
    const producedBy = new Map([['c1', 'google:a']]);
    expect(adaptPromptForModel(prompt, 'google:a', producedBy)).toEqual(prompt);
    const forB = adaptPromptForModel(prompt, 'google:b', producedBy);
    expect(forB[1]).toEqual({
      role: 'assistant',
      content: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'lookup', input: {}, providerOptions: { google: { thoughtSignature: SKIP_THOUGHT_SIGNATURE } } }],
      providerOptions: undefined,
    });
  });

  it('real Google provider: step 2 hits 429 on the primary, the fallback gets the sentinel, the tool ran once', async () => {
    vi.useRealTimers();
    const requests: { model: string; body: { contents: { role: string; parts: Record<string, unknown>[] }[] } }[] = [];
    let primaryCalls = 0;
    const sse = (obj: unknown) => new Response(`data: ${JSON.stringify(obj)}\n\n`, { status: 200, headers: { 'content-type': 'text/event-stream' } });
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const model = /models\/([^:]+):/.exec(url)?.[1] ?? '?';
      requests.push({ model, body: JSON.parse(String(init?.body)) });
      if (model === 'gemini-3.5-flash-lite') {
        primaryCalls++;
        if (primaryCalls === 1) {
          return sse({
            candidates: [{ content: { role: 'model', parts: [{ functionCall: { name: 'lookup', args: { q: 'dosa' } }, thoughtSignature: 'SIG-FROM-LITE' }] }, finishReason: 'STOP' }],
            usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2, totalTokenCount: 7 },
          });
        }
        return new Response(JSON.stringify(googleBody('30s')), { status: 429, headers: { 'content-type': 'application/json' } });
      }
      return sse({
        candidates: [{ content: { role: 'model', parts: [{ text: 'Found dosa.' }] }, finishReason: 'STOP' }],
        usageMetadata: { promptTokenCount: 9, candidatesTokenCount: 3, totalTokenCount: 12 },
      });
    };
    const google = createGoogle({ apiKey: 'test-key-not-real', fetch: fakeFetch });
    const router = new ModelRouter([
      { provider: 'google', label: 'google:gemini-3.5-flash-lite', model: google('gemini-3.5-flash-lite') },
      { provider: 'google', label: 'google:gemini-3.5-flash', model: google('gemini-3.5-flash') },
    ]);
    const { jsonSchema, tool, isStepCount } = await import('ai');
    let toolRuns = 0;
    const result = streamText({
      model: router.model(),
      prompt: 'find dosa',
      maxRetries: 0,
      stopWhen: isStepCount(3),
      onError: () => undefined,
      tools: { lookup: tool({ inputSchema: jsonSchema<{ q: string }>({ type: 'object', properties: { q: { type: 'string' } } }), execute: async () => (toolRuns++, { ok: true }) }) },
    });
    let text = '';
    for await (const p of result.fullStream) if (p.type === 'text-delta') text += p.text;
    expect(text).toBe('Found dosa.');
    expect(toolRuns).toBe(1);
    expect(requests.map((r) => r.model)).toEqual(['gemini-3.5-flash-lite', 'gemini-3.5-flash-lite', 'gemini-3.5-flash']);
    // The primary's retry of step 2 still carried its own signature...
    const ownRetry = requests[1]!.body.contents.find((c) => c.role === 'model')!;
    expect(ownRetry.parts[0]).toMatchObject({ functionCall: { name: 'lookup' }, thoughtSignature: 'SIG-FROM-LITE' });
    // ...and the fallback got the sentinel, never the other model's signature.
    const toFallback = requests[2]!.body.contents.find((c) => c.role === 'model')!;
    expect(toFallback.parts[0]).toMatchObject({ functionCall: { name: 'lookup' }, thoughtSignature: SKIP_THOUGHT_SIGNATURE });
    expect(JSON.stringify(requests[2]!.body)).not.toContain('SIG-FROM-LITE');
  });
});
