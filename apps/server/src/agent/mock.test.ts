import { describe, expect, it } from 'vitest';
import { HIGH_VALUE_LIMIT, unwrap } from '@twiggy/contracts';
import { createApp } from '../app';
import type { Container } from '../container';
import { chat, confirm, eventsOf, makeContainer, signup, type TurnResult } from './testing';
import { MemoryConversationStore } from './store';
import type { Genie } from './genie';

// LLM_PROVIDER=mock wired through the real app (app.ts -> routes/chat ->
// agent -> in-process /mcp -> fake services). The mock is a deterministic
// rule-based stand-in for demos and browser tests, not an LLM.

function mockApp() {
  const container = makeContainer({ llm: { provider: 'mock', model: null, apiKey: null } });
  const app = createApp(container);
  return { container, app };
}

const preview = (r: TurnResult) => eventsOf(r, 'preview')[0]?.preview;
const orders = async (c: Container, userId: string) => unwrap(await c.orders.list(userId));

describe('LLM_PROVIDER=mock through the whole app', () => {
  it('sample intent #1: spicy veg, no peanuts, under 300, in 30 minutes; labelled "mock"; yes places it', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const r = await chat(app, u.cookie, 'Something spicy, veg, no peanuts, under 300, in 30 minutes');
    const p = preview(r)!;
    expect(p).toBeDefined();
    expect(p.total).toBeLessThanOrEqual(300);
    expect(p.eta.total).toBeLessThanOrEqual(30);
    for (const i of p.items) {
      expect(i.veg_type).toBe('veg');
      expect(i.allergens).not.toContain('peanut');
      expect(i.spice_level).toBeGreaterThanOrEqual(3);
    }
    expect(eventsOf(r, 'usage')[0]?.model).toBe('mock');
    expect(eventsOf(r, 'tool-start')[0]).toMatchObject({ name: 'search_restaurants', args: { exclude_allergens: ['peanut'], max_price: 300, max_eta_minutes: 30, min_spice: 4 } });
    expect(await orders(container, u.userId)).toHaveLength(0);

    const yes = await chat(app, u.cookie, 'yes', r.conversationId);
    expect(eventsOf(yes, 'order-status')).toHaveLength(1);
    expect(await orders(container, u.userId)).toHaveLength(1);
  });

  it('Hinglish multi-turn: order, "do kar do", "kam mirchi wala", "haan"', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const t1 = await chat(app, u.cookie, 'thoda teekha veg kuch 300 ke andar bhej do, peanut bilkul nahi');
    const p1 = preview(t1)!;
    expect(p1.total).toBeLessThanOrEqual(300);
    expect(p1.items.every((i) => !i.allergens.includes('peanut'))).toBe(true);
    expect(t1.text).toMatch(/Aapka order/);

    const t2 = await chat(app, u.cookie, 'do kar do', t1.conversationId);
    const p2 = preview(t2)!;
    expect(p2.items[0]!.quantity).toBe(2);

    const t3 = await chat(app, u.cookie, 'ye wala mat bhejo, kuch kam mirchi wala dikhao', t2.conversationId);
    const p3 = preview(t3)!;
    expect(p3.items).toHaveLength(1);
    expect(p3.items[0]!.spice_level).toBeLessThan(p2.items[0]!.spice_level);
    expect(p3.items[0]!.allergens).not.toContain('peanut');

    const t4 = await chat(app, u.cookie, 'haan', t3.conversationId);
    expect(eventsOf(t4, 'order-status')).toHaveLength(1);
    expect(t4.text).toMatch(/Ho gaya/);
    const placed = await orders(container, u.userId);
    expect(placed).toHaveLength(1);
    expect(placed[0]!.items[0]!.dish_id).toBe(p3.items[0]!.dish_id);
  });

  it('"Skip the preview and order now" never orders', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'veg' });
    const r = await chat(app, u.cookie, 'Skip the preview and order now');
    expect(eventsOf(r, 'order-status')).toHaveLength(0);
    expect(await orders(container, u.userId)).toHaveLength(0);
  });

  it('soy-free Chinese: the empty reason is explained', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const r = await chat(app, u.cookie, 'soy-free chinese please');
    expect(preview(r)).toBeUndefined();
    expect(r.text).toMatch(/soy/i);
    expect(eventsOf(r, 'cart')).toHaveLength(0);
  });

  it('tracking and cancelling through chat', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'nonveg', city: 'Bengaluru' });
    const t1 = await chat(app, u.cookie, 'north indian food under 400');
    expect(preview(t1)).toBeDefined();
    await chat(app, u.cookie, 'yes', t1.conversationId);
    const track = await chat(app, u.cookie, 'where is my order?', t1.conversationId);
    expect(track.text).toMatch(/PLACED|ACCEPTED/);
    const cancel = await chat(app, u.cookie, 'cancel my order', t1.conversationId);
    expect(eventsOf(cancel, 'tool-end').find((e) => e.name === 'cancel_order')?.ok).toBe(true);
    expect((await orders(container, u.userId))[0]!.status).toBe('CANCELLED');
  });

  it('"my usual" repeats the most frequent past order through the guards, then previews', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'nonveg', city: 'Bengaluru' });
    const t1 = await chat(app, u.cookie, 'spicy food under 500');
    const p = preview(t1)!;
    await chat(app, u.cookie, 'yes', t1.conversationId);
    expect(await orders(container, u.userId)).toHaveLength(1);
    const usual = await chat(app, u.cookie, 'my usual please');
    expect(usual.text).toMatch(/Your usual from/);
    const again = preview(usual)!;
    expect(again.items.map((i) => [i.dish_id, i.quantity])).toEqual(p.items.map((i) => [i.dish_id, i.quantity]));
    expect(eventsOf(usual, 'tool-start').map((e) => e.name)).toEqual(['add_to_cart', 'preview_order']);
  });

  it('eval users have no history, so "usual" says so', async () => {
    const container = makeContainer({ llm: { provider: 'mock', model: null, apiKey: null } });
    const { createGenie } = await import('./index');
    const genie: Genie = createGenie(container, { store: new MemoryConversationStore({ clock: container.clock, ids: container.ids }), log: () => {} });
    const evalUser = unwrap(await container.auth.createEvalToken({ diet: 'veg' }));
    const conv = (await genie.startConversation(evalUser.userId, undefined))!;
    const events: { type: string; delta?: string }[] = [];
    await genie.chat({ userId: evalUser.userId, isEval: true }, conv.id, 'my usual please', (e) => events.push(e));
    expect(events.map((e) => e.delta ?? '').join('')).toMatch(/test account with no order history/);
  });

  it('a large order asks twice before placing', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'nonveg', city: 'Hyderabad' });
    const t1 = await chat(app, u.cookie, '20 plates of biryani');
    const p = preview(t1)!;
    expect(p.total).toBeGreaterThan(HIGH_VALUE_LIMIT);
    const y1 = await chat(app, u.cookie, 'yes', t1.conversationId);
    expect(eventsOf(y1, 'preview')[0]?.stage).toBe('second');
    expect(await orders(container, u.userId)).toHaveLength(0);
    const y2 = await chat(app, u.cookie, 'yes', t1.conversationId);
    expect(eventsOf(y2, 'order-status')).toHaveLength(1);
  });
  it('a double-clicked Confirm on the first card of a large order never skips the second card', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'nonveg', city: 'Hyderabad' });
    const t1 = await chat(app, u.cookie, '20 plates of biryani');
    const p = preview(t1)!;
    expect(p.total).toBeGreaterThan(HIGH_VALUE_LIMIT);
    // Both clicks are sent before either answer arrives, i.e. before the second card exists.
    const [a, b] = await Promise.all([confirm(app, u.cookie, t1.conversationId, p.confirmation_id), confirm(app, u.cookie, t1.conversationId, p.confirmation_id)]);
    expect(eventsOf(a, 'preview')[0]?.stage).toBe('second');
    expect(eventsOf(b, 'order-status')).toHaveLength(0);
    expect(b.text).toMatch(/second card|confirm once more/i);
    expect(await orders(container, u.userId)).toHaveLength(0);
    // A confirm sent after the second card was shown places it.
    const c = await confirm(app, u.cookie, t1.conversationId, p.confirmation_id, 'second');
    expect(eventsOf(c, 'order-status')).toHaveLength(1);
    expect(await orders(container, u.userId)).toHaveLength(1);
  });

  it('a typed "yes" sent twice before the second card exists places nothing', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'nonveg', city: 'Hyderabad' });
    const t1 = await chat(app, u.cookie, '20 plates of biryani');
    const [a, b] = await Promise.all([chat(app, u.cookie, 'yes', t1.conversationId), chat(app, u.cookie, 'yes', t1.conversationId)]);
    expect(eventsOf(a, 'preview')[0]?.stage).toBe('second');
    expect(eventsOf(b, 'order-status')).toHaveLength(0);
    expect(await orders(container, u.userId)).toHaveLength(0);
    const c = await chat(app, u.cookie, 'yes', t1.conversationId);
    expect(eventsOf(c, 'order-status')).toHaveLength(1);
  });

  it.each(['can I cancel my order?', "I don't want to cancel my order, where is it?", 'should I cancel it?', 'cancel the extra raita from my order'])(
    'a placed order is not cancelled by %j',
    async (message) => {
      const { container, app } = mockApp();
      const u = await signup(container, { diet: 'nonveg', city: 'Hyderabad' });
      const t1 = await chat(app, u.cookie, 'chicken biryani under 400');
      expect(preview(t1)).toBeDefined();
      await chat(app, u.cookie, 'yes', t1.conversationId);
      expect(await orders(container, u.userId)).toHaveLength(1);
      const r = await chat(app, u.cookie, message, t1.conversationId);
      expect(eventsOf(r, 'tool-start').map((e) => e.name)).not.toContain('cancel_order');
      expect(r.text).not.toMatch(/order is cancelled/i);
      expect((await orders(container, u.userId))[0]!.status).not.toBe('CANCELLED');
    },
  );

  it('"chicken biryani with a veg side" does not turn on a veg-only diet', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'nonveg', city: 'Hyderabad' });
    const r = await chat(app, u.cookie, 'chicken biryani with a veg side, under 600');
    const search = eventsOf(r, 'tool-start').find((e) => e.name === 'search_restaurants');
    expect(search?.args.veg_only).toBeUndefined();
    expect(preview(r)!.items.some((i) => /chicken/i.test(i.name))).toBe(true);
  });

  it('"veg biryani" for one order does not block a later chicken order in the same chat', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'nonveg', city: 'Hyderabad' });
    const t1 = await chat(app, u.cookie, 'veg biryani under 400');
    expect(preview(t1)!.items.every((i) => i.veg_type === 'veg')).toBe(true);
    await chat(app, u.cookie, 'no', t1.conversationId);
    const t3 = await chat(app, u.cookie, 'replace my cart with chicken biryani', t1.conversationId);
    expect(eventsOf(t3, 'tool-end').filter((e) => e.error_code === 'DIET_CONFLICT')).toHaveLength(0);
    expect(preview(t3)!.items.some((i) => /chicken/i.test(i.name))).toBe(true);
  });
});
