import { afterEach, describe, expect, it, vi } from 'vitest';
import { unwrap, type MenuDish } from '@twiggy/contracts';
import type { Container } from '../container';
import { MODEL_WAIT_STEP } from './genie';
import { parseResilience, resolveModels } from './providers';
import { MemoryConversationStore } from './store';
import { chat, chatApp, confirm, eventsOf, makeContainer, quota429, resolved, scriptedModel, signup, type ScriptFn, type TurnResult } from './testing';

// Genie under provider rate limits, with scripted mock models and fake
// timers. No real model is called and no .env is read.

async function orderableDish(container: Container, userId: string): Promise<MenuDish> {
  for (const r of container.catalog.listRestaurants()) {
    if (r.city !== 'Bengaluru' || !r.is_open) continue;
    const menu = unwrap(await container.catalog.getMenu(userId, { restaurant_id: r.id }));
    const d = menu.dishes.find((x) => x.orderable && x.price < 500);
    if (d) return d;
  }
  throw new Error('no dish');
}

const addFirstMatch: ScriptFn = (v) => {
  const r = (v.last?.output.restaurants as { matching_dishes: { id: string }[] }[])[0]!;
  return { tool: 'add_to_cart', args: { dish_id: r.matching_dishes[0]!.id } };
};

const toolStarts = (r: TurnResult, name: string) => eventsOf(r, 'tool-start').filter((e) => e.name === name);

/** Run a request while fake time moves on in 1 s steps. */
async function withTime<T>(fn: () => Promise<T>): Promise<T> {
  let done = false;
  const p = fn().finally(() => (done = true));
  for (let i = 0; !done && i < 600; i++) await vi.advanceTimersByTimeAsync(1000);
  return p;
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a rate limit in the middle of a turn', () => {
  it('step 2 hits 429 on the primary: the fallback carries on, no tool runs twice, no error', async () => {
    const container = makeContainer();
    const primary = scriptedModel([{ tool: 'search_restaurants', args: { query: 'dosa' } }, { fail: quota429('25s') }]);
    const backup = scriptedModel([addFirstMatch, { tool: 'preview_order' }, { text: 'Here is your preview.' }]);
    const { app } = chatApp(container, { models: { primary: { ok: true, value: resolved(primary.model, 'google:lite') }, fallback: resolved(backup.model, 'google:flash') } });
    const u = await signup(container, { diet: 'veg' });
    const t0 = Date.now();
    const r = await chat(app, u.cookie, 'masala dosa please');
    expect(Date.now() - t0).toBeLessThan(5000); // no 25 s wait: the fallback was free
    expect(eventsOf(r, 'error')).toEqual([]);
    expect(toolStarts(r, 'search_restaurants')).toHaveLength(1);
    expect(toolStarts(r, 'add_to_cart')).toHaveLength(1);
    expect(toolStarts(r, MODEL_WAIT_STEP)).toHaveLength(0);
    expect(eventsOf(r, 'preview')).toHaveLength(1);
    expect(r.text).toContain('Here is your preview.');
    expect(eventsOf(r, 'usage')[0]?.model).toBe('google:lite + google:flash');
  });

  it('the cooldown is shared: the next user goes straight to the fallback', async () => {
    const container = makeContainer();
    const primary = scriptedModel([{ fail: quota429('30s') }]);
    const backup = scriptedModel([{ text: 'Hi from backup.' }, { text: 'Hi again from backup.' }]);
    const { app } = chatApp(container, { models: { primary: { ok: true, value: resolved(primary.model, 'p') }, fallback: resolved(backup.model, 'b') } });
    const a = await signup(container, { diet: 'veg' });
    const b = await signup(container, { diet: 'veg' });
    expect((await chat(app, a.cookie, 'hello, what is good today?')).text).toContain('Hi from backup.');
    const callsBefore = primary.model.doStreamCalls.length;
    const r = await chat(app, b.cookie, 'hello, what is good today?');
    expect(r.text).toContain('Hi again from backup.');
    expect(primary.model.doStreamCalls.length).toBe(callsBefore); // extraction and chat both skipped the cooling primary
  });

  it('with no fallback: waits the retry delay with a visible trace step, then finishes the turn', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const container = makeContainer();
    const only = scriptedModel([{ tool: 'search_restaurants', args: { query: 'dosa' } }, { fail: quota429('20s') }, addFirstMatch, { tool: 'preview_order' }, { text: 'Ready to confirm.' }]);
    const { app } = chatApp(container, { models: { primary: { ok: true, value: resolved(only.model, 'google:lite') }, fallback: null } });
    const u = await signup(container, { diet: 'veg' });
    const r = await withTime(() => chat(app, u.cookie, 'masala dosa please'));
    expect(eventsOf(r, 'error')).toEqual([]);
    const waitStart = toolStarts(r, MODEL_WAIT_STEP);
    expect(waitStart).toHaveLength(1);
    expect(waitStart[0]!.args).toEqual({ model: 'google:lite', reason: 'rate_limit', seconds: 20 });
    const waitEnd = eventsOf(r, 'tool-end').find((e) => e.name === MODEL_WAIT_STEP)!;
    expect(waitEnd).toMatchObject({ ok: true, error_code: null, call_id: waitStart[0]!.call_id });
    expect(waitEnd.ms).toBeGreaterThanOrEqual(20_000);
    // The wait step comes before the steps it delayed, and the tool before it ran once.
    const names = eventsOf(r, 'tool-start').map((e) => e.name);
    expect(names).toEqual(['search_restaurants', MODEL_WAIT_STEP, 'add_to_cart', 'preview_order']);
    expect(eventsOf(r, 'preview')).toHaveLength(1);
  });
});

describe('everything exhausted', () => {
  async function previewThenDown() {
    const container = makeContainer();
    const store = new MemoryConversationStore({ clock: container.clock, ids: container.ids });
    const u = await signup(container, { diet: 'nonveg', city: 'Bengaluru' });
    const dish = await orderableDish(container, u.userId);
    const healthy = scriptedModel([{ tool: 'add_to_cart', args: { dish_id: dish.id, quantity: 1 } }, { tool: 'preview_order' }, { text: 'Ready.' }]);
    const up = chatApp(container, { store, models: { primary: { ok: true, value: resolved(healthy.model) }, fallback: null } });
    const t1 = await chat(up.app, u.cookie, `I want ${dish.name}`);
    const preview = eventsOf(t1, 'preview')[0]!.preview;
    // Same conversation store, now every call of both models is rate limited for longer than the wait budget.
    const p = scriptedModel([], { fallbackStep: { fail: quota429('60s') } });
    const f = scriptedModel([], { fallbackStep: { fail: quota429('90s') } });
    const logs: { message: string; details?: Record<string, unknown> }[] = [];
    const down = chatApp(container, {
      store,
      models: { primary: { ok: true, value: resolved(p.model, 'google:lite') }, fallback: resolved(f.model, 'google:flash') },
      log: (message, details) => logs.push({ message, details }),
    });
    const modelCalls = () => p.model.doStreamCalls.length + f.model.doStreamCalls.length;
    return { container, u, t1, preview, down, modelCalls, logs };
  }

  it('a clear busy message, cart kept, the pending preview still confirmable by button', async () => {
    const { container, u, t1, preview, down, modelCalls } = await previewThenDown();
    const t0 = Date.now();
    const busy = await chat(down.app, u.cookie, 'actually, is it spicy?', t1.conversationId);
    expect(Date.now() - t0).toBeLessThan(5000); // 60 s and 90 s are past the 45 s budget: no pointless wait
    const err = eventsOf(busy, 'error');
    expect(err).toHaveLength(1);
    expect(err[0]).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
    expect(err[0]!.message).toMatch(/busy/i);
    expect(err[0]!.message).toMatch(/cart is kept/i);
    expect(err[0]!.message).toMatch(/preview is still valid/i);
    expect(err[0]!.message).toMatch(/about 60 seconds/);
    expect(busy.events.at(-1)?.type).toBe('done');
    expect(unwrap(await container.cart.get(u.userId)).cart.items).toHaveLength(1);

    const callsBefore = modelCalls();
    const c = await confirm(down.app, u.cookie, t1.conversationId, preview.confirmation_id);
    expect(eventsOf(c, 'error')).toEqual([]);
    expect(eventsOf(c, 'order-status')).toHaveLength(1);
    expect(unwrap(await container.orders.list(u.userId))).toHaveLength(1);
    expect(modelCalls()).toBe(callsBefore); // confirming needs no model at all
  });

  it('with the LLM fully down a typed "yes" still places the pending preview, without any model call', async () => {
    const { container, u, t1, down, modelCalls } = await previewThenDown();
    const before = modelCalls();
    const r = await chat(down.app, u.cookie, 'yes', t1.conversationId);
    expect(eventsOf(r, 'error')).toEqual([]);
    expect(eventsOf(r, 'order-status')).toHaveLength(1);
    expect(unwrap(await container.orders.list(u.userId))).toHaveLength(1);
    expect(modelCalls()).toBe(before);
  });

  it('logs carry model, status, quota id and delay only; the SDK never dumps the error to the console', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { u, t1, down, logs } = await previewThenDown();
    await chat(down.app, u.cookie, 'my secret note: I am allergic to peanuts', t1.conversationId);
    expect(consoleError).not.toHaveBeenCalled();
    // (The scripted mock has no doGenerate, so extraction fails as a plain Error first: kind 'other'.)
    const failed = logs.filter((l) => l.message === 'model call failed' && l.details?.status === 429);
    expect(failed.length).toBeGreaterThan(0);
    expect(failed[0]!.details).toEqual({
      model: 'google:lite',
      error: 'AI_APICallError',
      kind: 'rate_limit',
      status: 429,
      quota_id: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier',
      retry_delay_ms: 60_000,
      cooldown_ms: 60_000,
    });
    const all = JSON.stringify(logs);
    expect(all).not.toMatch(/secret|peanut|SECRET USER PROMPT|exceeded your current quota|googleapis|test-key/i);
  });

  it('a non-quota failure keeps the old LLM_UNAVAILABLE answer, also with the preview kept', async () => {
    const container = makeContainer();
    const store = new MemoryConversationStore({ clock: container.clock, ids: container.ids });
    const u = await signup(container, { diet: 'nonveg', city: 'Bengaluru' });
    const dish = await orderableDish(container, u.userId);
    const healthy = scriptedModel([{ tool: 'add_to_cart', args: { dish_id: dish.id, quantity: 1 } }, { tool: 'preview_order' }, { text: 'Ready.' }]);
    const t1 = await chat(chatApp(container, { store, models: { primary: { ok: true, value: resolved(healthy.model) }, fallback: null } }).app, u.cookie, `I want ${dish.name}`);
    const broken = scriptedModel([], { fallbackStep: { error: 'boom' } });
    const app = chatApp(container, { store, models: { primary: { ok: true, value: resolved(broken.model) }, fallback: null } }).app;
    const r = await chat(app, u.cookie, 'is it spicy?', t1.conversationId);
    expect(eventsOf(r, 'error')[0]).toMatchObject({ code: 'LLM_UNAVAILABLE', retryable: true });
    expect(eventsOf(r, 'error')[0]!.message).toMatch(/preview is still valid/i);
    const c = await chat(app, u.cookie, 'yes', t1.conversationId);
    expect(eventsOf(c, 'order-status')).toHaveLength(1);
  });

  it('a turn that changed the cart before the model failed does not revive the old preview', async () => {
    const container = makeContainer();
    const store = new MemoryConversationStore({ clock: container.clock, ids: container.ids });
    const u = await signup(container, { diet: 'nonveg', city: 'Bengaluru' });
    const dish = await orderableDish(container, u.userId);
    const healthy = scriptedModel([{ tool: 'add_to_cart', args: { dish_id: dish.id, quantity: 1 } }, { tool: 'preview_order' }, { text: 'Ready.' }]);
    const t1 = await chat(chatApp(container, { store, models: { primary: { ok: true, value: resolved(healthy.model) }, fallback: null } }).app, u.cookie, `I want ${dish.name}`);
    const half = scriptedModel([{ tool: 'update_cart', args: { dish_id: dish.id, quantity: 2 } }], { fallbackStep: { fail: quota429('120s') } });
    const app = chatApp(container, { store, models: { primary: { ok: true, value: resolved(half.model) }, fallback: null } }).app;
    const r = await chat(app, u.cookie, 'make it two', t1.conversationId);
    expect(eventsOf(r, 'error')[0]).toMatchObject({ code: 'RATE_LIMITED' });
    expect(eventsOf(r, 'error')[0]!.message).not.toMatch(/preview/i);
    const c = await chat(app, u.cookie, 'yes', t1.conversationId);
    expect(eventsOf(c, 'order-status')).toHaveLength(0);
    expect(unwrap(await container.orders.list(u.userId))).toHaveLength(0);
  });
});

describe('a model that hangs or breaks off', () => {
  const overloaded = Object.assign(new Error('overloaded'), { statusCode: 503 });
  const two = (primary: ReturnType<typeof scriptedModel>, backup: ReturnType<typeof scriptedModel>) => ({
    models: { primary: { ok: true as const, value: resolved(primary.model, 'p') }, fallback: resolved(backup.model, 'b') },
  });

  it('a call that goes silent is given up after 15 s and the fallback finishes the turn', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const container = makeContainer();
    const primary = scriptedModel([{ tool: 'search_restaurants', args: { query: 'dosa' } }, { hang: true }]);
    const backup = scriptedModel([addFirstMatch, { tool: 'preview_order' }, { text: 'Here is your preview.' }]);
    const { app } = chatApp(container, two(primary, backup));
    const u = await signup(container, { diet: 'veg' });
    const t0 = Date.now();
    const r = await withTime(() => chat(app, u.cookie, 'masala dosa please'));
    expect(Date.now() - t0).toBeLessThan(30_000);
    expect(eventsOf(r, 'error')).toEqual([]);
    expect(eventsOf(r, 'preview')).toHaveLength(1);
    expect(toolStarts(r, 'search_restaurants')).toHaveLength(1);
  });

  it('with every model silent the turn ends honestly within a minute', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const container = makeContainer();
    const hang = () => scriptedModel([], { fallbackStep: { hang: true } });
    const { app } = chatApp(container, two(hang(), hang()));
    const u = await signup(container, { diet: 'veg' });
    const t0 = Date.now();
    const r = await withTime(() => chat(app, u.cookie, 'masala dosa please'));
    expect(Date.now() - t0).toBeLessThan(75_000);
    expect(eventsOf(r, 'error').map((e) => e.code)).toEqual(['RATE_LIMITED']);
  });

  it('never waits for a busy model just to add a closing sentence to a ready preview', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    const container = makeContainer();
    const primary = scriptedModel([{ tool: 'search_restaurants', args: { query: 'dosa' } }, addFirstMatch, { tool: 'preview_order' }, { fail: quota429('25s') }]);
    const { app } = chatApp(container, { models: { primary: { ok: true, value: resolved(primary.model, 'p') }, fallback: null } });
    const u = await signup(container, { diet: 'veg' });
    const t0 = Date.now();
    const r = await withTime(() => chat(app, u.cookie, 'masala dosa please'));
    expect(Date.now() - t0).toBeLessThan(15_000); // the model asked for 25 s
    expect(eventsOf(r, 'error')).toEqual([]);
    expect(eventsOf(r, 'preview')).toHaveLength(1);
    expect(r.text).toMatch(/ready to check/);
  });

  it('a reply that breaks off mid-sentence resumes once with the tool results it had', async () => {
    const container = makeContainer();
    const primary = scriptedModel([{ tool: 'search_restaurants', args: { query: 'dosa' } }, { text: 'How about a', breakOff: overloaded }]);
    const backup = scriptedModel([addFirstMatch, { tool: 'preview_order' }, { text: 'Here is your preview.' }]);
    const { app } = chatApp(container, two(primary, backup));
    const u = await signup(container, { diet: 'veg' });
    const r = await chat(app, u.cookie, 'masala dosa please');
    expect(eventsOf(r, 'error')).toEqual([]);
    expect(eventsOf(r, 'tool-start').map((e) => e.name)).toEqual(['search_restaurants', 'add_to_cart', 'preview_order']);
    expect(eventsOf(r, 'preview')).toHaveLength(1);
  });

  it('breaking off twice ends with the honest error', async () => {
    const container = makeContainer();
    const broken = { text: 'Hmm', breakOff: overloaded };
    const { app } = chatApp(container, two(scriptedModel([broken, broken]), scriptedModel([broken, broken])));
    const u = await signup(container, { diet: 'veg' });
    const r = await chat(app, u.cookie, 'masala dosa please');
    expect(eventsOf(r, 'error')).toHaveLength(1);
    expect(eventsOf(r, 'preview')).toHaveLength(0);
  });

  it('losing only the closing sentence is no error: the ready preview is shown and "yes" places it', async () => {
    const container = makeContainer();
    const primary = scriptedModel([{ tool: 'search_restaurants', args: { query: 'dosa' } }, addFirstMatch, { tool: 'preview_order' }, { text: 'How about', breakOff: overloaded }]);
    const { app } = chatApp(container, two(primary, scriptedModel([])));
    const u = await signup(container, { diet: 'veg' });
    const r = await chat(app, u.cookie, 'masala dosa please');
    expect(eventsOf(r, 'error')).toEqual([]);
    expect(eventsOf(r, 'preview')).toHaveLength(1);
    expect(r.text).toMatch(/ready to check/);
    expect(eventsOf(await chat(app, u.cookie, 'yes', r.conversationId), 'order-status')).toHaveLength(1);
  });
});

describe('configuration', () => {
  it('LLM_FALLBACK_API_KEY defaults to LLM_API_KEY for the same provider only', () => {
    const same = resolveModels({ provider: 'google', model: 'gemini-3.5-flash-lite', apiKey: 'k1' }, { provider: 'google', model: 'gemini-3.5-flash', apiKey: null }, { baseUrl: null, fallbackBaseUrl: null });
    expect(same.fallback?.label).toBe('google:gemini-3.5-flash');
    const other = resolveModels({ provider: 'google', model: 'gemini-3.5-flash-lite', apiKey: 'k1' }, { provider: 'anthropic', model: 'claude-x', apiKey: null }, { baseUrl: null, fallbackBaseUrl: null });
    expect(other.fallback).toBeNull();
    const own = resolveModels({ provider: 'google', model: 'a', apiKey: 'k1' }, { provider: 'Google', model: 'b', apiKey: 'k2' }, { baseUrl: null, fallbackBaseUrl: null });
    expect(own.fallback?.label).toBe('google:b');
  });

  it('LLM_MAX_RPM and LLM_MAX_WAIT_SECONDS', () => {
    expect(parseResilience({})).toEqual({ maxRpm: null, maxWaitMs: 45_000 });
    expect(parseResilience({ LLM_MAX_RPM: '14', LLM_MAX_WAIT_SECONDS: '30' })).toEqual({ maxRpm: 14, maxWaitMs: 30_000 });
    expect(parseResilience({ LLM_MAX_RPM: '0', LLM_MAX_WAIT_SECONDS: '0' })).toEqual({ maxRpm: null, maxWaitMs: 0 });
    expect(parseResilience({ LLM_MAX_RPM: 'lots', LLM_MAX_WAIT_SECONDS: '-1' })).toEqual({ maxRpm: null, maxWaitMs: 45_000 });
  });
});
