import type { Cart, CartItem, ChatStreamEvent, PreviewOrderOutput, Profile } from '@twiggy/contracts';
import { describe, expect, it } from 'vitest';
import { chatReducer, initialChatState, previewAvailability, previewPositions, profileConflicts, toolOutcome, waitingStatus, type AssistantMessage, type ChatState } from '../src/lib/chat-model';

const cart = (version: number): Cart => ({ restaurant: null, items: [], total: 0, eta: null, version });
const preview = (id: string): PreviewOrderOutput => ({
  confirmation_id: id,
  expires_at: '2030-01-01T00:00:00.000Z',
  restaurant: { id: 'R001', name: 'Chaat Hub 1' },
  items: [],
  total: 343,
  eta: { prep: 10, travel: 20, total: 30 },
  delivery_address: { text: 'Home', city: 'Bengaluru', lat: 12.97, lng: 77.59 },
  high_value: false,
  budget_exceeded: false,
  budget_delta: null,
  message: 'ok',
  warnings: [],
});

function run(state: ChatState, pendingId: string, events: ChatStreamEvent[]): ChatState {
  return events.reduce((s, event) => chatReducer(s, { type: 'event', pendingId, event }), state);
}

const assistant = (s: ChatState, i = -1) => s.messages.at(i) as AssistantMessage;

describe('chatReducer', () => {
  it('builds a reply from a full stream: text, tools, cart, preview, usage', () => {
    let s = chatReducer(initialChatState, { type: 'user', id: 'u1', text: 'spicy', via: 'typed', pendingId: 'a1' });
    expect(s.busy).toBe(true);
    s = run(s, 'a1', [
      { type: 'start', conversation_id: 'cnv_1', message_id: 'msg_1' },
      { type: 'tool-start', call_id: 'c1', name: 'search_restaurants', args: { query: 'spicy' } },
      { type: 'tool-end', call_id: 'c1', name: 'search_restaurants', ok: true, ms: 12, summary: '3 restaurants', error_code: null, restaurants: [{ id: 'R007', name: 'Dosa Junction 7', is_open: true, description_flagged: true }] },
      { type: 'tool-start', call_id: 'c2', name: 'add_to_cart', args: { dish_id: 'D0010' } },
      { type: 'tool-end', call_id: 'c2', name: 'add_to_cart', ok: false, ms: 3, summary: 'Blocked: contains peanut', error_code: 'ALLERGEN_CONFLICT' },
      { type: 'text-delta', delta: 'Here ' },
      { type: 'text-delta', delta: 'you go.' },
      { type: 'cart', cart: cart(4) },
      { type: 'preview', stage: 'first', preview: preview('cnf_a') },
      { type: 'text-delta', delta: 'Shall I?' },
      { type: 'usage', tokens: { input: 1, output: 2, total: 3 }, cost: null, ms: 900, model: 'm' },
      { type: 'done', conversation_id: 'cnv_1', message_id: 'msg_1' },
    ]);
    const a = assistant(s);
    expect(s.conversationId).toBe('cnv_1');
    expect(s.busy).toBe(false);
    expect(a.status).toBe('done');
    expect(a.tools.map((t) => [t.state, t.summary])).toEqual([
      ['ok', '3 restaurants'],
      ['error', 'Blocked: contains peanut'],
    ]);
    expect(a.tools[0]!.restaurants).toEqual([{ id: 'R007', name: 'Dosa Junction 7', is_open: true, description_flagged: true }]);
    expect(a.tools[1]!.restaurants).toBeUndefined();
    expect(a.parts.map((p) => p.kind)).toEqual(['text', 'preview', 'text']);
    expect(a.parts[0]).toEqual({ kind: 'text', text: 'Here you go.' });
    expect(a.parts[1]).toMatchObject({ kind: 'preview', preview: { confirmation_id: 'cnf_a' } });
    expect(a.usage).toEqual({ tokens: 3, ms: 900, model: 'm', cost: null });
    expect(s.cart?.version).toBe(4);
  });

  it('an error event marks the reply failed and running tools stop', () => {
    let s = chatReducer(initialChatState, { type: 'user', id: 'u1', text: 'x', via: 'typed', pendingId: 'a1' });
    s = run(s, 'a1', [
      { type: 'start', conversation_id: 'c', message_id: 'm' },
      { type: 'tool-start', call_id: 'c1', name: 'search_restaurants', args: {} },
      { type: 'error', code: 'LLM_UNAVAILABLE', message: 'down', retryable: true },
      { type: 'done', conversation_id: 'c', message_id: 'm' },
    ]);
    expect(assistant(s).status).toBe('error');
    expect(assistant(s).error).toEqual({ code: 'LLM_UNAVAILABLE', message: 'down', retryable: true });
    expect(assistant(s).tools[0]!.state).toBe('error');
  });

  it('replies to a button press are never auto-retried', () => {
    const s = chatReducer(initialChatState, { type: 'user', id: 'u1', text: 'Confirm order', via: 'button', pendingId: 'a1' });
    expect(assistant(s).canRetry).toBe(false);
    const t = chatReducer(initialChatState, { type: 'user', id: 'u1', text: 'hi', via: 'voice', pendingId: 'a1' });
    expect(assistant(t).canRetry).toBe(true);
  });

  it('a client failure ends the turn', () => {
    let s = chatReducer(initialChatState, { type: 'user', id: 'u1', text: 'x', via: 'typed', pendingId: 'a1' });
    s = chatReducer(s, { type: 'failed', pendingId: 'a1', code: 'NETWORK', message: 'cut off', retryable: true });
    expect(s.busy).toBe(false);
    expect(assistant(s).status).toBe('error');
  });
});

describe('preview positions and availability', () => {
  const build = (): ChatState => {
    let s = initialChatState;
    s = chatReducer(s, { type: 'user', id: 'u1', text: 'a', via: 'typed', pendingId: 'a1' });
    s = run(s, 'a1', [{ type: 'preview', stage: 'first', preview: preview('cnf_1') }]);
    s = chatReducer(s, { type: 'user', id: 'u2', text: 'b', via: 'typed', pendingId: 'a2' });
    s = run(s, 'a2', [{ type: 'preview', stage: 'first', preview: preview('cnf_2') }]);
    return s;
  };

  it('only the newest preview is active; older ones are superseded', () => {
    expect([...previewPositions(build().messages)]).toEqual([
      ['a2:0', 'active'],
      ['a1:0', 'superseded'],
    ]);
  });

  it('a preview followed by a placed order is ordered, even with a later preview', () => {
    let s = build();
    const order = { type: 'order-status', order_id: 'ord_1', status: 'PLACED', at: '2030-01-01T00:00:00Z', order: null } as const;
    s = chatReducer(s, { type: 'user', id: 'u3', text: 'yes', via: 'typed', pendingId: 'a3' });
    s = run(s, 'a3', [{ ...order, order: { id: 'ord_1', restaurant: { id: 'R1', name: 'X' }, status: 'PLACED', items: [], total: 1, eta: { prep: 1, travel: 1, total: 2 }, delivery_address: { text: 't', city: 'Pune', lat: 1, lng: 1 }, placed_at: '2030-01-01T00:00:00Z', cancelled_at: null } }]);
    s = chatReducer(s, { type: 'user', id: 'u4', text: 'again', via: 'typed', pendingId: 'a4' });
    s = run(s, 'a4', [{ type: 'preview', stage: 'first', preview: preview('cnf_3') }]);
    expect(previewPositions(s.messages).get('a2:0')).toBe('ordered');
    expect(previewPositions(s.messages).get('a4:0')).toBe('active');
    expect(previewPositions(s.messages).get('a1:0')).toBe('superseded');
  });

  const item = (over: Partial<CartItem> = {}): CartItem => ({
    dish_id: 'D0001',
    name: 'Kadai Paneer (Combo)',
    unit_price: 300,
    quantity: 1,
    line_total: 300,
    veg_type: 'veg',
    jain_friendly: false,
    spice_level: 2,
    allergens: ['dairy'],
    prep_minutes: 15,
    ...over,
  });
  const address = { text: 'Home', city: 'Bengaluru' as const, lat: 12.97, lng: 77.59 };
  const profile = (over: Partial<Profile> = {}): Profile => ({
    user_id: 'usr_1',
    diet: 'veg',
    allergens: ['peanut'],
    custom_allergens: [],
    budget: null,
    address,
    updated_at: '2026-01-01T00:00:00.000Z',
    ...over,
  });
  const pv = (items: CartItem[] = [item()]): PreviewOrderOutput => ({ ...preview('cnf_x'), items, delivery_address: address });
  const cartOf = (items: CartItem[], version: number): Cart => ({
    restaurant: { id: 'R001', name: 'Chaat Hub 1', city: 'Bengaluru', is_open: true },
    items,
    total: items.reduce((s, i) => s + i.line_total, 0),
    eta: { prep: 15, travel: 20, total: 35 },
    version,
  });
  const base = { position: 'active' as const, preview: pv(), cart: cartOf([item()], 3), profile: profile(), now: Date.parse('2029-12-31T23:59:00Z') };

  it('a cart whose contents changed after the preview makes it stale; past expiry makes it expired', () => {
    expect(previewAvailability(base)).toBe('active');
    expect(previewAvailability({ ...base, cart: cartOf([item({ quantity: 2, line_total: 600 })], 4) })).toBe('stale');
    expect(previewAvailability({ ...base, cart: cartOf([], 4) })).toBe('stale');
    expect(previewAvailability({ ...base, profile: profile({ address: { ...address, text: 'Office' } }) })).toBe('stale');
    expect(previewAvailability({ ...base, now: Date.parse('2030-01-01T00:00:01Z') })).toBe('expired');
    expect(previewAvailability({ ...base, position: 'superseded' })).toBe('superseded');
  });

  it('staleness follows cart contents, not the order of cart and preview events in a turn', () => {
    // The server sends the cart event after the preview (e.g. once at the end of the turn).
    let s = chatReducer(initialChatState, { type: 'cart', cart: cartOf([], 1) });
    s = chatReducer(s, { type: 'user', id: 'u1', text: 'paneer', via: 'typed', pendingId: 'a1' });
    s = run(s, 'a1', [
      { type: 'start', conversation_id: 'c', message_id: 'm' },
      { type: 'preview', stage: 'first', preview: pv() },
      { type: 'cart', cart: cartOf([item()], 2) },
      { type: 'done', conversation_id: 'c', message_id: 'm' },
    ]);
    const card = assistant(s).parts[0]!;
    expect(card.kind).toBe('preview');
    const at = (cart: Cart | null) => previewAvailability({ ...base, preview: card.kind === 'preview' ? card.preview : pv(), cart });
    expect(at(s.cart)).toBe('active');
    // A version bump with the same contents (an edit undone) matches the server hash, so the card stays valid.
    expect(at(cartOf([item()], 9))).toBe('active');
    // Before the first GET /api/cart answers, the card is not judged stale.
    expect(at(null)).toBe('active');
  });

  it('a profile change that the items break blocks the card, before stale or expired', () => {
    expect(previewAvailability({ ...base, profile: profile({ allergens: ['peanut', 'dairy'] }) })).toBe('blocked');
    expect(previewAvailability({ ...base, profile: profile({ diet: 'jain' }) })).toBe('blocked');
    expect(previewAvailability({ ...base, profile: profile({ custom_allergens: ['paneer'] }) })).toBe('blocked');
    expect(previewAvailability({ ...base, cart: cartOf([], 5), profile: profile({ allergens: ['dairy'] }) })).toBe('blocked');
    expect(profileConflicts([item(), item({ dish_id: 'D2', name: 'Egg Roll', veg_type: 'egg', allergens: ['egg', 'gluten'] })], profile({ allergens: ['dairy', 'gluten'] }))).toEqual({
      allergens: ['dairy', 'gluten'],
      custom: [],
      diet: ['Egg Roll'],
    });
    expect(profileConflicts([item({ veg_type: 'egg' })], profile({ diet: 'eggetarian', allergens: [] }))).toEqual({ allergens: [], custom: [], diet: [] });
  });
});

describe('tool outcomes', () => {
  it('only guardrail and consent refusals count as blocked', () => {
    expect(toolOutcome({ state: 'error', errorCode: 'ALLERGEN_CONFLICT' })).toBe('blocked');
    expect(toolOutcome({ state: 'error', errorCode: 'DIET_CONFLICT' })).toBe('blocked');
    expect(toolOutcome({ state: 'error', errorCode: 'CONFIRMATION_STALE' })).toBe('blocked');
    expect(toolOutcome({ state: 'error', errorCode: 'CART_EMPTY' })).toBe('failed');
    expect(toolOutcome({ state: 'error', errorCode: 'RESTAURANT_NOT_FOUND' })).toBe('failed');
    expect(toolOutcome({ state: 'error', errorCode: null })).toBe('failed');
    expect(toolOutcome({ state: 'ok', errorCode: null })).toBe('ok');
  });

  it('a tool still running when the stream drops is a failure, not a block', () => {
    let s = chatReducer(initialChatState, { type: 'user', id: 'u1', text: 'x', via: 'typed', pendingId: 'a1' });
    s = run(s, 'a1', [{ type: 'tool-start', call_id: 'c1', name: 'search_restaurants', args: {} }]);
    s = chatReducer(s, { type: 'failed', pendingId: 'a1', code: 'NETWORK', message: 'cut off', retryable: true });
    const t = assistant(s).tools[0]!;
    expect(toolOutcome(t)).toBe('failed');
    expect(t.summary).toBe('Did not finish');
  });
});

describe('waitingStatus (Genie waiting for a rate-limited AI model)', () => {
  const step = (state: 'running' | 'ok' | 'error', args: Record<string, unknown> = { model: 'google:lite', reason: 'rate_limit', seconds: 25 }) => ({
    name: 'waiting_for_ai',
    state,
    args,
  });

  it('says it in plain words while the wait runs', () => {
    expect(waitingStatus([step('running')])).toBe("Genie's AI is busy, waiting about 25 s");
    expect(waitingStatus([step('running', {})])).toBe("Genie's AI is busy, waiting a moment");
  });

  it('is gone once the wait ended, and ignores real tools', () => {
    expect(waitingStatus([step('ok')])).toBeNull();
    expect(waitingStatus([{ name: 'search_restaurants', state: 'running', args: { seconds: 3 } }])).toBeNull();
  });
});
