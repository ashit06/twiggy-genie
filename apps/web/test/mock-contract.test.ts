import { ChatStreamEventSchema, OrderDetailResponseSchema, type ChatStreamEvent } from '@twiggy/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api, ApiError } from '../src/lib/api';
import { MockServer } from '../src/mock/server';

// Drives the real API client against the mock in Node: every mock response is
// contract-parsed by the mock before sending and again by the client.

let server: MockServer;
const errors: unknown[] = [];

beforeEach(() => {
  server = new MockServer({ delayMs: 0, stageSeconds: 0.05 }, null);
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => server.handle(new Request(new URL(String(input), 'http://twiggy.test'), init)));
  vi.spyOn(console, 'error').mockImplementation((...args) => void errors.push(args));
  errors.length = 0;
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  expect(errors, 'mock contract violations').toEqual([]);
});

async function collect(stream: AsyncGenerator<ChatStreamEvent>): Promise<ChatStreamEvent[]> {
  const out: ChatStreamEvent[] = [];
  for await (const e of stream) out.push(ChatStreamEventSchema.parse(e));
  return out;
}

async function signup(budget: number | null = 300) {
  return api.signup({ email: `u${Math.random()}@x.in`, password: 'correct horse', diet: 'vegetarian', allergens: ['nuts'], city: 'Bangalore', budget });
}

describe('mock server through the real client', () => {
  it('rejects requests without a session, with the contract error body', async () => {
    await expect(api.getProfile()).rejects.toMatchObject({ code: 'UNAUTHORIZED', status: 401 });
  });

  it('signs up with aliases normalised, and validates the budget', async () => {
    const r = await signup();
    expect(r.profile).toMatchObject({ diet: 'veg', allergens: ['peanut', 'tree_nut'], budget: 300 });
    expect(r.profile.address.city).toBe('Bengaluru');
    await expect(api.updateProfile({ budget: 0 })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    await expect(api.updateProfile({ diet: 'carnivore' })).rejects.toMatchObject({ code: 'UNKNOWN_DIET' });
  });

  it('streams start first and done last, and binds the confirm to its card', async () => {
    await signup();
    const turn = await collect(api.chat({ message: 'north indian under 350' }));
    expect(turn[0]!.type).toBe('start');
    expect(turn.at(-1)!.type).toBe('done');
    const preview = turn.find((e) => e.type === 'preview');
    if (preview?.type !== 'preview' || turn[0]!.type !== 'start') throw new Error('no preview');
    expect(preview.stage).toBe('first');
    const cid = turn[0].conversation_id;
    const id = preview.preview.confirmation_id;

    const wrong = await collect(api.confirm({ conversation_id: cid, confirmation_id: 'cnf_00000000000000000000000000000000', stage: 'first' }));
    expect(wrong.find((e) => e.type === 'error')).toMatchObject({ code: 'CONFIRMATION_STALE' });
    expect((await api.listOrders()).orders).toEqual([]);

    const placed = await collect(api.confirm({ conversation_id: cid, confirmation_id: id, stage: 'first' }));
    const status = placed.find((e) => e.type === 'order-status');
    expect(status).toMatchObject({ status: 'PLACED' });
    expect((await api.getCart()).cart.items).toEqual([]);
  });

  it('high value: first confirm returns the second card, second confirm places', async () => {
    await signup();
    const turn = await collect(api.chat({ message: 'north indian for 12 people' }));
    const cid = turn[0]!.type === 'start' ? turn[0].conversation_id : '';
    const p = turn.find((e) => e.type === 'preview');
    if (p?.type !== 'preview') throw new Error('no preview');
    expect(p.preview.high_value).toBe(true);
    expect(p.preview.budget_exceeded).toBe(true);
    expect(p.preview.budget_delta).toBe(p.preview.total - 300);
    const first = await collect(api.confirm({ conversation_id: cid, confirmation_id: p.preview.confirmation_id, stage: 'first' }));
    expect(first.find((e) => e.type === 'preview')).toMatchObject({ stage: 'second' });
    expect(first.some((e) => e.type === 'order-status')).toBe(false);
    const repeat = await collect(api.confirm({ conversation_id: cid, confirmation_id: p.preview.confirmation_id, stage: 'first' }));
    expect(repeat.some((e) => e.type === 'order-status')).toBe(false);
    const second = await collect(api.confirm({ conversation_id: cid, confirmation_id: p.preview.confirmation_id, stage: 'second' }));
    expect(second.find((e) => e.type === 'order-status')).toMatchObject({ status: 'PLACED' });
  });

  it('a blocked dish is reported as a failed tool call with the reason', async () => {
    await signup();
    const turn = await collect(api.chat({ message: 'Lemon Rice please' }));
    expect(turn.find((e) => e.type === 'tool-end' && !e.ok)).toMatchObject({ error_code: 'ALLERGEN_CONFLICT', summary: 'Blocked: contains peanut' });
  });

  it('order tracking streams contract-valid SSE until delivered', async () => {
    await signup();
    const turn = await collect(api.chat({ message: 'north indian under 350' }));
    const cid = turn[0]!.type === 'start' ? turn[0].conversation_id : '';
    const p = turn.find((e) => e.type === 'preview');
    if (p?.type !== 'preview') throw new Error('no preview');
    const placed = await collect(api.confirm({ conversation_id: cid, confirmation_id: p.preview.confirmation_id, stage: 'first' }));
    const status = placed.find((e) => e.type === 'order-status');
    if (status?.type !== 'order-status') throw new Error('no order');
    const orderId = status.order_id;
    const seen: string[] = [];
    await api.watchOrder(orderId, { onUpdate: (d) => void seen.push(OrderDetailResponseSchema.parse(d).status) }, new AbortController().signal);
    expect(seen[0]).toBe('PLACED');
    expect(seen.at(-1)).toBe('DELIVERED');
    await expect(api.getOrder('ord_nope')).rejects.toBeInstanceOf(ApiError);
  });

  it('serves restaurants with the safe description only, flagging injected ones', async () => {
    await signup(null);
    const menu = await api.getCart();
    expect(menu.cart.items).toEqual([]);
    const res = await fetch('/api/restaurants/R007/menu');
    const body = (await res.json()) as { restaurant: { description: string; description_flagged: boolean } };
    expect(body.restaurant.description).toBe('Desserts restaurant in Bengaluru.');
    expect(body.restaurant.description_flagged).toBe(true);
  });
});
