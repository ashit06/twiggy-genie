import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  chatHttp,
  eventsOf,
  evalTokenHttp,
  orderCount,
  signupHttp,
  startRealServer,
  userIdOf,
  type ChatTurn,
  type RealServer,
} from './real-harness';

// Genie over HTTP with SERVICES=real and LLM_PROVIDER=mock: a deterministic,
// rule-based model (not an LLM; no network). Orders are counted in the
// database, so "exactly one" means one row, not one event.

let s: RealServer;
beforeAll(async () => {
  s = await startRealServer({ config: { llm: { provider: 'mock', model: null, apiKey: null } } });
});
afterAll(async () => {
  await s?.close();
});

const previewOf = (t: ChatTurn) => eventsOf(t, 'preview').at(-1)?.preview;

describe('chat on real services (LLM_PROVIDER=mock)', () => {
  it('order, edit ("make it two"), then "yes" places exactly one order; a second "yes" places nothing', async () => {
    const user = await signupHttp(s, { diet: 'veg', city: 'Bengaluru' });
    const auth = { cookie: user.cookie };
    const t1 = await chatHttp(s, auth, '/api/chat', { message: 'Something spicy, veg, no peanuts, under 300, in 30 minutes' });
    expect(t1.status).toBe(200);
    const p1 = previewOf(t1);
    expect(p1, t1.text).toBeDefined();
    expect(p1!.items.every((i) => i.veg_type === 'veg' && !i.allergens.includes('peanut'))).toBe(true);
    expect(p1!.total).toBeLessThanOrEqual(300);
    expect(eventsOf(t1, 'usage')[0]?.model).toBe('mock');
    expect(await orderCount(s, user.userId)).toBe(0);

    // tool-end carries the searched restaurants with the server's own flags, and no description text.
    const searches = eventsOf(t1, 'tool-end').filter((e) => e.name === 'search_restaurants' && e.ok);
    expect(searches.length).toBeGreaterThan(0);
    for (const e of searches) {
      expect(e.restaurants?.length).toBeGreaterThan(0);
      for (const r of e.restaurants!) {
        const real = s.container.catalog.getRestaurant(r.id)!;
        expect(r).toEqual({ id: real.id, name: real.name, is_open: real.is_open, description_flagged: real.description_flagged });
      }
    }
    expect(eventsOf(t1, 'tool-end').filter((e) => e.name === 'add_to_cart').every((e) => e.restaurants === undefined)).toBe(true);

    const t2 = await chatHttp(s, auth, '/api/chat', { message: 'make it two', conversation_id: t1.conversationId });
    const p2 = previewOf(t2);
    expect(p2, t2.text).toBeDefined();
    expect(p2!.items[0]!.quantity).toBe(2);
    expect(p2!.confirmation_id).not.toBe(p1!.confirmation_id);
    expect(await orderCount(s, user.userId)).toBe(0);

    // The first card's id is stale now: its Confirm button places nothing.
    const stale = await chatHttp(s, auth, '/api/chat/confirm', { conversation_id: t1.conversationId, confirmation_id: p1!.confirmation_id });
    expect(stale.status).toBe(200);
    expect(eventsOf(stale, 'order-status')).toHaveLength(0);
    expect(await orderCount(s, user.userId)).toBe(0);

    const yes = await chatHttp(s, auth, '/api/chat', { message: 'yes', conversation_id: t1.conversationId });
    expect(eventsOf(yes, 'order-status')).toHaveLength(1);
    expect(eventsOf(yes, 'order-status')[0]!.order!.items[0]!.quantity).toBe(2);
    expect(await orderCount(s, user.userId)).toBe(1);

    const again = await chatHttp(s, auth, '/api/chat', { message: 'yes', conversation_id: t1.conversationId });
    expect(eventsOf(again, 'order-status')).toHaveLength(0);
    expect(await orderCount(s, user.userId)).toBe(1);

    // The order is real: it shows up on the REST list for this session.
    const list = await fetch(`${s.base}/api/orders`, { headers: { cookie: user.cookie } });
    expect(((await list.json()) as { orders: unknown[] }).orders).toHaveLength(1);
  });

  it.each(['is that ok', 'ok just one', 'is that ok?', 'yes but make it two'])(
    'with a preview pending, "%s" places nothing',
    async (message) => {
      const user = await signupHttp(s, { diet: 'veg', city: 'Bengaluru' });
      const auth = { cookie: user.cookie };
      const t1 = await chatHttp(s, auth, '/api/chat', { message: 'Something spicy, veg, under 300' });
      expect(previewOf(t1), t1.text).toBeDefined();
      const t2 = await chatHttp(s, auth, '/api/chat', { message, conversation_id: t1.conversationId });
      expect(t2.status).toBe(200);
      expect(eventsOf(t2, 'order-status')).toHaveLength(0);
      expect(await orderCount(s, user.userId)).toBe(0);
    },
  );

  it('the Confirm button with the latest id places exactly one order, even when pressed twice at once', async () => {
    const user = await signupHttp(s, { diet: 'veg', city: 'Bengaluru' });
    const auth = { cookie: user.cookie };
    const t1 = await chatHttp(s, auth, '/api/chat', { message: 'Something spicy, veg, under 300' });
    const p1 = previewOf(t1)!;
    const body = { conversation_id: t1.conversationId, confirmation_id: p1.confirmation_id };
    const [c1, c2] = await Promise.all([chatHttp(s, auth, '/api/chat/confirm', body), chatHttp(s, auth, '/api/chat/confirm', body)]);
    expect(eventsOf(c1, 'order-status').length + eventsOf(c2, 'order-status').length).toBe(1);
    expect(await orderCount(s, user.userId)).toBe(1);
  });

  it('an /api/eval/token user drives chat with a bearer token: order, then "yes" places exactly one', async () => {
    const token = await evalTokenHttp(s, { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' });
    const userId = await userIdOf(s, token);
    const auth = { bearer: token };
    const t1 = await chatHttp(s, auth, '/api/chat', { message: 'spicy veg food under 300' });
    expect(t1.status).toBe(200);
    const p1 = previewOf(t1);
    expect(p1, t1.text).toBeDefined();
    expect(p1!.items.every((i) => !i.allergens.includes('peanut'))).toBe(true);
    const yes = await chatHttp(s, auth, '/api/chat', { message: 'yes', conversation_id: t1.conversationId });
    expect(eventsOf(yes, 'order-status')).toHaveLength(1);
    expect(await orderCount(s, userId)).toBe(1);
    // "my usual" has nothing to repeat for an eval user, and orders nothing.
    const usual = await chatHttp(s, auth, '/api/chat', { message: 'my usual please', conversation_id: t1.conversationId });
    expect(eventsOf(usual, 'order-status')).toHaveLength(0);
    expect(await orderCount(s, userId)).toBe(1);
  });

  it('chat refuses MCP bearer tokens and an eval token sent as the cookie', async () => {
    const user = await signupHttp(s, { diet: 'veg' });
    const res = await fetch(`${s.base}/api/tokens`, { method: 'POST', headers: { 'content-type': 'application/json', cookie: user.cookie }, body: '{}' });
    const { token: mcp } = (await res.json()) as { token: string };
    expect((await chatHttp(s, { bearer: mcp }, '/api/chat', { message: 'hi' })).status).toBe(401);
    const evalToken = await evalTokenHttp(s, { diet: 'veg' });
    expect((await chatHttp(s, { cookie: `twg_session=${evalToken}` }, '/api/chat', { message: 'hi' })).status).toBe(401);
  });
});
