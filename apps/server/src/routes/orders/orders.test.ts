import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { eq } from 'drizzle-orm';
import {
  ErrorBodySchema,
  FakeClock,
  OrderDetailResponseSchema,
  OrdersListResponseSchema,
  SESSION_COOKIE,
  SequentialIds,
  unwrap,
  type StageSeconds,
} from '@twiggy/contracts';
import { cartItems, carts, users, type DbHandle } from '@twiggy/db';
import { createTestDb } from '@twiggy/db/testing';
import { createOrderEventBus, createOrderService, createOrderTicker, type InProcessOrderEventBus, type OrderTicker } from '@twiggy/domain';
import { createFakeServices, type FakeServices } from '@twiggy/fakes';
import { createApp } from '../../app';
import { testConfig } from '../../config';
import type { Container } from '../../container';
import type { AppEnv } from '../../http/types';
import { ordersRoutes, SSE_HEARTBEAT } from '.';

const STAGES: StageSeconds = { PLACED: 45, ACCEPTED: 45, PREPARING: 60, OUT_FOR_DELIVERY: 60 };

let db: DbHandle;
let clock: FakeClock;
let fakes: FakeServices;
let bus: InProcessOrderEventBus;
let ticker: OrderTicker;
let container: Container;

beforeAll(async () => {
  db = await createTestDb({ seed: true });
  clock = new FakeClock('2026-01-01T12:00:00.000Z');
  const ids = new SequentialIds();
  fakes = createFakeServices({ clock, ids, stageSeconds: STAGES });
  bus = createOrderEventBus();
  const orders = createOrderService({
    db: db.db,
    clock,
    ids,
    profiles: fakes.profile,
    catalog: fakes.catalog,
    guardrails: fakes.guardrails,
    bus,
    stageSeconds: STAGES,
  });
  ticker = createOrderTicker({ db: db.db, clock, ids, bus });
  container = { ...fakes, config: testConfig(), db, clock, ids, mode: 'fake', orders, orderEvents: bus, tasks: [ticker] };
});
afterAll(async () => {
  await db?.close();
});

/** The orders module alone, mounted at /api like app.ts does. */
function app(heartbeatMs = 60_000) {
  const a = new Hono<AppEnv>();
  a.route('/api', ordersRoutes(container, { heartbeatMs }));
  return a;
}

async function sessionUser() {
  const { userId, token } = await fakes.createUser({ diet: 'veg', kind: 'session' });
  await db.db.insert(users).values({ id: userId, isEval: false });
  return { userId, headers: { authorization: `Bearer ${token}` }, token };
}

async function placeOrder(userId: string) {
  const cartId = `crt_${userId}`;
  await db.db.delete(carts).where(eq(carts.userId, userId));
  await db.db.insert(carts).values({ id: cartId, userId, restaurantId: 'R001', version: 1 });
  await db.db.insert(cartItems).values({ cartId, dishId: 'D0001', quantity: 1 });
  const preview = unwrap(await container.orders.preview(userId));
  return unwrap(await container.orders.place(userId, { confirmation_id: preview.confirmation_id, confirm_high_value: false })).order;
}

interface SseBlock {
  event?: string;
  id?: string;
  data?: string;
  comment?: string;
}

/** Minimal SSE reader over a fetch Response body. */
function sse(res: Response) {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  return {
    async next(): Promise<SseBlock | null> {
      for (;;) {
        const end = buffer.indexOf('\n\n');
        if (end >= 0) {
          const raw = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const block: SseBlock = {};
          for (const line of raw.split('\n')) {
            if (line.startsWith(':')) block.comment = line.slice(1).trim();
            else if (line.startsWith('event: ')) block.event = line.slice(7);
            else if (line.startsWith('id: ')) block.id = line.slice(4);
            else if (line.startsWith('data: ')) block.data = (block.data ? `${block.data}\n` : '') + line.slice(6);
          }
          return block;
        }
        const { done, value } = await reader.read();
        if (done) return null;
        buffer += decoder.decode(value, { stream: true });
      }
    },
    /** Next block that is not a heartbeat. */
    async nextEvent(): Promise<SseBlock | null> {
      for (;;) {
        const b = await this.next();
        if (!b || b.event) return b;
      }
    },
    cancel: () => reader.cancel(),
  };
}

const state = (b: SseBlock | null) => {
  expect(b?.event).toBe('status');
  return OrderDetailResponseSchema.parse(JSON.parse(b!.data!));
};

describe('GET /api/orders and /api/orders/:id', () => {
  it('needs a session: no token, a bad token and a non-session token are 401', async () => {
    const evalToken = unwrap(await fakes.auth.createEvalToken({ diet: 'veg' })).token;
    for (const headers of [{}, { authorization: 'Bearer twg_nope' }, { authorization: `Bearer ${evalToken}` }]) {
      for (const path of ['/api/orders', '/api/orders/ord_x', '/api/orders/ord_x/events']) {
        const res = await app().request(path, { headers });
        expect(res.status).toBe(401);
        expect(ErrorBodySchema.parse(await res.json()).error.code).toBe('UNAUTHORIZED');
      }
    }
  });

  it('is mounted by app.ts and accepts the session cookie', async () => {
    const u = await sessionUser();
    expect((await createApp(container).request('/api/orders')).status).toBe(401);
    const res = await createApp(container).request('/api/orders', { headers: { cookie: `${SESSION_COOKIE}=${u.token}` } });
    expect(res.status).toBe(200);
    expect(OrdersListResponseSchema.parse(await res.json())).toEqual({ orders: [] });
  });

  it('lists the caller\'s orders newest first and tracks one, in the contract shapes', async () => {
    const a = await sessionUser();
    const first = await placeOrder(a.userId);
    clock.advanceSeconds(1);
    const second = await placeOrder(a.userId);
    const list = OrdersListResponseSchema.strict().parse(await (await app().request('/api/orders', { headers: a.headers })).json());
    expect(list.orders.map((o) => o.id)).toEqual([second.id, first.id]);

    const res = await app().request(`/api/orders/${first.id}`, { headers: a.headers });
    expect(res.status).toBe(200);
    const detail = OrderDetailResponseSchema.strict().parse(await res.json());
    expect(detail).toMatchObject({ order: { id: first.id }, status: 'PLACED', can_cancel: true });
  });

  it('answers 404 ORDER_NOT_FOUND for another user\'s order and an unknown id', async () => {
    const a = await sessionUser();
    const b = await sessionUser();
    const order = await placeOrder(a.userId);
    for (const path of [`/api/orders/${order.id}`, '/api/orders/ord_unknown', `/api/orders/${order.id}/events`]) {
      const res = await app().request(path, { headers: b.headers });
      expect(res.status).toBe(404);
      expect(ErrorBodySchema.parse(await res.json()).error.code).toBe('ORDER_NOT_FOUND');
    }
    const list = OrdersListResponseSchema.parse(await (await app().request('/api/orders', { headers: b.headers })).json());
    expect(list.orders).toEqual([]);
  });

  it('answers 404 ORDER_NOT_FOUND, not 500, for an id with a NUL byte', async () => {
    const u = await sessionUser();
    for (const path of ['/api/orders/%00', '/api/orders/ord_%00/events']) {
      const res = await createApp(container).request(path, { headers: u.headers });
      expect(res.status).toBe(404);
      expect(ErrorBodySchema.parse(await res.json()).error.code).toBe('ORDER_NOT_FOUND');
    }
  });
});

describe('GET /api/orders/:id/events (SSE)', () => {
  it('sends the current state first, then each change, then closes after a final state and unsubscribes', async () => {
    const u = await sessionUser();
    const order = await placeOrder(u.userId);
    const before = bus.size;
    const res = await app().request(`/api/orders/${order.id}/events`, { headers: u.headers });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
    const stream = sse(res);

    const first = await stream.nextEvent();
    expect(first?.id).toBe('1');
    expect(state(first)).toMatchObject({ order: { id: order.id }, status: 'PLACED', timeline: [{ status: 'PLACED' }] });
    expect(bus.size).toBe(before + 1);

    clock.advanceSeconds(45);
    await ticker.tick();
    expect(state(await stream.nextEvent())).toMatchObject({ status: 'ACCEPTED', can_cancel: true });

    unwrap(await container.orders.cancel(u.userId, { order_id: order.id }));
    const last = state(await stream.nextEvent());
    expect(last).toMatchObject({ status: 'CANCELLED', can_cancel: false, minutes_remaining: 0 });
    expect(last.timeline.map((t) => t.status)).toEqual(['PLACED', 'ACCEPTED', 'CANCELLED']);

    expect(await stream.next()).toBeNull();
    expect(bus.size).toBe(before);
  });

  it('for an order that is already delivered sends one state and closes', async () => {
    const u = await sessionUser();
    const order = await placeOrder(u.userId);
    clock.advanceMinutes(10);
    const before = bus.size;
    const stream = sse(await app().request(`/api/orders/${order.id}/events`, { headers: u.headers }));
    expect(state(await stream.nextEvent())).toMatchObject({ status: 'DELIVERED', minutes_remaining: 0 });
    expect(await stream.next()).toBeNull();
    expect(bus.size).toBe(before);
  });

  it('sends heartbeat comments while nothing changes', async () => {
    const u = await sessionUser();
    const order = await placeOrder(u.userId);
    const stream = sse(await app(20).request(`/api/orders/${order.id}/events`, { headers: u.headers }));
    expect(state(await stream.next())).toMatchObject({ status: 'PLACED' });
    const beat = await stream.next();
    expect(beat).toEqual({ comment: SSE_HEARTBEAT.slice(1).trim() });
    await stream.cancel();
  });

  it('releases its subscription and heartbeat when the client disconnects', async () => {
    const u = await sessionUser();
    const order = await placeOrder(u.userId);
    const before = bus.size;
    const timers = vi.spyOn(globalThis, 'clearInterval');
    const stream = sse(await app(20).request(`/api/orders/${order.id}/events`, { headers: u.headers }));
    expect(state(await stream.nextEvent())).toMatchObject({ status: 'PLACED' });
    expect(bus.size).toBe(before + 1);
    await stream.cancel();
    await vi.waitFor(() => expect(bus.size).toBe(before));
    expect(timers).toHaveBeenCalled();
    timers.mockRestore();
    // Changes after the disconnect reach nobody and break nothing.
    clock.advanceSeconds(45);
    await ticker.tick();
    expect(bus.size).toBe(before);
  });

  it('releases the subscription when the request is aborted', async () => {
    const u = await sessionUser();
    const order = await placeOrder(u.userId);
    const before = bus.size;
    const controller = new AbortController();
    const res = await app().request(`/api/orders/${order.id}/events`, { headers: u.headers, signal: controller.signal });
    const stream = sse(res);
    expect(state(await stream.nextEvent())).toMatchObject({ status: 'PLACED' });
    controller.abort();
    await vi.waitFor(() => expect(bus.size).toBe(before));
  });

  it('over a real HTTP socket, a client that hangs up releases its subscription', async () => {
    const u = await sessionUser();
    const order = await placeOrder(u.userId);
    const before = bus.size;
    const server = serve({ fetch: app(50).fetch, port: 0, hostname: '127.0.0.1' });
    try {
      await new Promise<void>((resolve) => (server.listening ? resolve() : server.once('listening', () => resolve())));
      const { port } = server.address() as AddressInfo;
      const controller = new AbortController();
      const res = await fetch(`http://127.0.0.1:${port}/api/orders/${order.id}/events`, { headers: u.headers, signal: controller.signal });
      expect(res.headers.get('content-type')).toMatch(/^text\/event-stream/);
      const stream = sse(res);
      expect(state(await stream.nextEvent())).toMatchObject({ status: 'PLACED' });
      expect(bus.size).toBe(before + 1);
      controller.abort();
      await vi.waitFor(() => expect(bus.size).toBe(before), { timeout: 5000 });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
