import {
  CUISINES,
  ChatStreamEventSchema,
  SPICY_MIN,
  SPICY_RELAXED_MIN,
  MILD_MAX,
  TRACE_RESTAURANTS_MAX,
  encodeChatEvent,
  type ChatStreamEvent,
  type DomainError,
  type ErrorCode,
  type PreviewOrderOutput,
  type TraceRestaurant,
} from '@twiggy/contracts';
import type { ConversationState, MockBackend, MockResult } from './backend';
import { newId } from './backend';
import { dishById, restaurantById } from './data';

/** Mirrors the server's tool-end `restaurants`: id, name, is_open, description_flagged only. */
function mockTraceRestaurants(name: string, r: MockResult<unknown>): { restaurants?: TraceRestaurant[] } {
  if (!r.ok) return {};
  const v = r.value as { restaurants?: unknown[]; restaurant?: unknown };
  const list = name === 'search_restaurants' ? (v.restaurants ?? []) : name === 'get_menu' && v.restaurant ? [v.restaurant] : [];
  const out = (list as Record<string, unknown>[]).slice(0, TRACE_RESTAURANTS_MAX).map((x) => ({
    id: String(x.id),
    name: String(x.name),
    is_open: Boolean(x.is_open),
    description_flagged: Boolean(x.description_flagged),
  }));
  return out.length ? { restaurants: out } : {};
}

// MOCK ONLY (dev and tests). A scripted stand-in for the Genie agent (the agent module).
// It reads a few keywords, drives the mock backend through the same tool
// names the real agent uses, and emits contract-valid NDJSON events. It is
// deliberately simple: it exists so every screen state can be exercised.

export interface ScriptHooks {
  /** Make the next turn fail with this error event (e.g. LLM_UNAVAILABLE). */
  failNext: ErrorCode | null;
  /** Make the next turn reply with exactly this text and nothing else. */
  nextReply: string | null;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export class EventWriter {
  private seq = 0;
  constructor(
    private readonly push: (line: string) => void,
    private readonly delayMs: number,
  ) {}

  /** Validates against the contract before sending; a bad event throws, failing the test that caused it. */
  async emit(event: ChatStreamEvent): Promise<void> {
    const parsed = ChatStreamEventSchema.parse(event);
    this.push(encodeChatEvent(parsed));
    if (this.delayMs) await sleep(this.delayMs);
  }

  async say(text: string): Promise<void> {
    for (const chunk of text.match(/\S+\s*|\s+/g) ?? []) await this.emit({ type: 'text-delta', delta: chunk });
  }

  callId(): string {
    this.seq += 1;
    return `call_${this.seq}`;
  }
}

const CONSENT = /^(yes|yes please|yep|yeah|confirm|go ahead|place it|haan|haan ji|ha kar do|haan kar do|ok place it)[.! ]*$/;
const DECLINE = /^(no|nope|not now|don'?t|nahi|mat karo)[.! ]*$/;

const STOP = new Set(
  'something some want wanna please order get me i a an the for and under below within with in min mins minutes spicy mild food dish nice good hungry kuch accha acha sa bhai mangwa do chahiye karo rs rupees veg dinner lunch breakfast snack quick light that arrives arrive bite late night time can you could would like to of my is it from teekha thoda bhej ke andar wala something. comforting filling two people party team office'.split(
    ' ',
  ),
);

const CUISINE_WORDS: Record<string, string> = {
  biryani: 'Biryani',
  chinese: 'Chinese',
  dessert: 'Desserts',
  desserts: 'Desserts',
  sweet: 'Desserts',
  healthy: 'Healthy',
  seafood: 'Seafood',
  street: 'Street Food',
  chaat: 'Street Food',
};

interface Intent {
  tokens: string[];
  cuisine: string | undefined;
  maxPrice: number | undefined;
  minSpice: number | undefined;
  maxSpice: number | undefined;
  people: number | undefined;
}

export function parseIntent(text: string): Intent {
  const t = text.toLowerCase();
  let cuisine: string | undefined;
  for (const c of CUISINES) if (t.includes(c.toLowerCase())) cuisine = c;
  const words = t.split(/[^a-z0-9]+/).filter(Boolean);
  if (!cuisine) for (const w of words) if (CUISINE_WORDS[w]) cuisine = CUISINE_WORDS[w];
  const price = /(?:under|below|within|upto|up to|ke andar|max)\s*₹?\s*(\d{2,5})|₹\s?(\d{2,5})|(\d{2,5})\s*(?:ke andar|rs|rupees)/.exec(t);
  const people = /(?:for|feed)\s+(\d{1,2})\b|(\d{1,2})\s+(?:people|of us|persons|friends)/.exec(t);
  const partyWords = /\b(party|team|office)\b/.test(t);
  const cuisineWords = new Set((cuisine ?? '').toLowerCase().split(' '));
  return {
    tokens: words.filter((w) => !STOP.has(w) && !/^\d+$/.test(w) && !cuisineWords.has(w) && !CUISINE_WORDS[w] && w.length > 2),
    cuisine,
    maxPrice: price ? Number(price[1] ?? price[2] ?? price[3]) : undefined,
    minSpice: /\b(spicy|teekha|hot)\b/.test(t) ? SPICY_MIN : undefined,
    maxSpice: /\b(mild|light|halka|not spicy|kam mirchi)\b/.test(t) ? MILD_MAX : undefined,
    people: people ? Number(people[1] ?? people[2]) : partyWords ? 8 : undefined,
  };
}

const isVague = (i: Intent) =>
  !i.tokens.length && !i.cuisine && i.maxPrice === undefined && i.minSpice === undefined && i.maxSpice === undefined;

function blockedSummary(e: DomainError): string {
  const reasons = Array.isArray(e.details.reasons) ? (e.details.reasons as string[]) : null;
  if (reasons?.length) return `Blocked: ${reasons.map((r) => r.toLowerCase()).join(', ')}`;
  return `${e.code}: ${e.message}`;
}

export class MockGenie {
  constructor(
    private readonly backend: MockBackend,
    private readonly hooks: ScriptHooks,
  ) {}

  private async tool<T>(
    w: EventWriter,
    name: string,
    args: Record<string, unknown>,
    run: () => MockResult<T>,
    summarize: (v: T) => string,
  ): Promise<MockResult<T>> {
    const callId = w.callId();
    await w.emit({ type: 'tool-start', call_id: callId, name, args });
    const t0 = performance.now();
    const r = run();
    await w.emit({
      type: 'tool-end',
      call_id: callId,
      name,
      ok: r.ok,
      ms: Math.round((performance.now() - t0) * 10) / 10 + 40,
      summary: r.ok ? summarize(r.value) : blockedSummary(r.error),
      error_code: r.ok ? null : r.error.code,
      ...mockTraceRestaurants(name, r),
    });
    return r;
  }

  private conversation(userId: string, id: string | undefined): [string, ConversationState] {
    const db = this.backend.db;
    if (id && db.conversations[id]?.userId === userId) return [id, db.conversations[id]!];
    const fresh = newId('cnv_');
    db.conversations[fresh] = { userId, pending: null, askedLastTurn: false };
    return [fresh, db.conversations[fresh]!];
  }

  async turn(w: EventWriter, userId: string, conversationId: string | undefined, text: string): Promise<void> {
    const [cid, conv] = this.conversation(userId, conversationId);
    const mid = newId('msg_');
    const t0 = performance.now();
    await w.emit({ type: 'start', conversation_id: cid, message_id: mid });
    try {
      if (this.hooks.failNext) {
        const code = this.hooks.failNext;
        this.hooks.failNext = null;
        await w.emit({
          type: 'error',
          code,
          message: code === 'LLM_UNAVAILABLE' ? 'The assistant model is not responding right now.' : 'Something went wrong.',
          retryable: true,
        });
      } else if (this.hooks.nextReply !== null) {
        const reply = this.hooks.nextReply;
        this.hooks.nextReply = null;
        await w.say(reply);
      } else {
        await this.respond(w, userId, conv, text.trim());
      }
    } finally {
      this.backend.save();
    }
    await w.emit({
      type: 'usage',
      tokens: { input: 900 + text.length * 2, output: 120, total: 1020 + text.length * 2 },
      cost: null,
      ms: Math.round(performance.now() - t0),
      model: 'mock-genie',
    });
    await w.emit({ type: 'done', conversation_id: cid, message_id: mid });
  }

  async confirm(w: EventWriter, userId: string, conversationId: string, confirmationId: string, stage: 'first' | 'second'): Promise<void> {
    const [cid, conv] = this.conversation(userId, conversationId);
    const mid = newId('msg_');
    await w.emit({ type: 'start', conversation_id: cid, message_id: mid });
    if (!conv.pending || conv.pending.confirmationId !== confirmationId) {
      await w.emit({
        type: 'error',
        code: 'CONFIRMATION_STALE',
        message: 'That preview is out of date, so nothing was ordered. Ask me for a fresh preview.',
        retryable: false,
      });
    } else if (conv.pending.stage === 'second' && stage !== 'second') {
      await w.say('This order is above ₹2,000, so it needs a second confirmation. Please check the second card and confirm once more to place it.');
    } else {
      await this.place(w, userId, conv);
    }
    this.backend.save();
    await w.emit({ type: 'done', conversation_id: cid, message_id: mid });
  }

  private async place(w: EventWriter, userId: string, conv: ConversationState): Promise<void> {
    const pending = conv.pending!;
    const r = await this.tool(
      w,
      'place_order',
      { confirmation_id: pending.confirmationId, confirm_high_value: pending.stage === 'second' },
      () => this.backend.place(userId, pending.confirmationId, pending.stage === 'second'),
      (o) => `Order ${o.id} placed`,
    );
    if (!r.ok) {
      if (r.error.code === 'HIGH_VALUE_CONFIRMATION_REQUIRED') {
        const preview = this.backend.db.confirmations[pending.confirmationId]!.preview;
        conv.pending = { confirmationId: pending.confirmationId, stage: 'second' };
        await w.say(`One more check: this order is **₹${preview.total.toLocaleString('en-IN')}**, above ₹2,000. `);
        await w.emit({ type: 'preview', stage: 'second', preview });
        await w.say('Confirm once more and I will place it.');
        return;
      }
      conv.pending = null;
      await w.say(`I could not place it: ${r.error.message} ${r.error.next_step ?? ''}`.trim());
      return;
    }
    conv.pending = null;
    const order = r.value;
    await w.emit({ type: 'cart', cart: this.backend.cart(userId) });
    await w.emit({ type: 'order-status', order_id: order.id, status: 'PLACED', at: order.placed_at, order });
    await w.say(`Done. Your order from **${order.restaurant.name}** is placed and should arrive in about ${order.eta.total} minutes. I will keep you posted here.`);
  }

  private async respond(w: EventWriter, userId: string, conv: ConversationState, text: string): Promise<void> {
    const t = text.toLowerCase();
    const wasAsked = conv.askedLastTurn;
    conv.askedLastTurn = false;

    if (conv.pending && CONSENT.test(t)) return this.place(w, userId, conv);
    if (conv.pending && DECLINE.test(t)) {
      conv.pending = null;
      return w.say('No problem, nothing was ordered and your cart is as it was. What should I change?');
    }
    conv.pending = null;
    if (CONSENT.test(t)) return w.say("There's nothing waiting for a yes right now. What would you like to eat?");

    const cart = this.backend.cart(userId);
    const qtyEdit = /\b(make it|do kar do|double it|make that)\b\s*(two|2|three|3|four|4)?/.exec(t);
    if (qtyEdit || /^do kar do/.test(t)) {
      if (!cart.items.length) {
        conv.askedLastTurn = true;
        return w.say('Your cart is empty. What would you like me to get? A dish, a cuisine, or something spicy under a price works.');
      }
      if (cart.items.length > 1) {
        conv.askedLastTurn = true;
        return w.say(`Which one should I change: ${cart.items.map((i) => `**${i.name}**`).join(' or ')}?`);
      }
      const word = qtyEdit?.[2] ?? 'two';
      const qty = { two: 2, '2': 2, three: 3, '3': 3, four: 4, '4': 4 }[word] ?? 2;
      const line = cart.items[0]!;
      const r = await this.tool(w, 'update_cart', { dish_id: line.dish_id, quantity: qty }, () => this.backend.setQuantity(userId, line.dish_id, qty), (c) => `${line.name} × ${qty}, ₹${c.total}`);
      if (!r.ok) return w.say(r.error.message);
      await w.emit({ type: 'cart', cart: r.value });
      await w.say(`Made it ${qty} × **${line.name}**. `);
      return this.previewAndAsk(w, userId, conv);
    }

    if (/\b(swap|less spicy|kam mirchi|milder|something else)\b/.test(t)) {
      const line = cart.items[0];
      if (!line || !cart.restaurant) {
        conv.askedLastTurn = true;
        return w.say('There is nothing in your cart to swap yet. What would you like?');
      }
      const menu = await this.tool(w, 'get_menu', { restaurant_id: cart.restaurant.id, max_spice: Math.max(0, line.spice_level - 1) }, () => this.backend.menu(userId, cart.restaurant!.id), (m) => `${m.dishes.filter((d) => d.orderable).length} dishes you can order`);
      if (!menu.ok) return w.say(menu.error.message);
      const alt = menu.value.dishes.filter((d) => d.orderable && d.spice_level < line.spice_level && d.id !== line.dish_id).sort((a, b) => b.rating - a.rating)[0];
      if (!alt) return w.say(`I could not find anything milder than ${line.name} at ${cart.restaurant.name} that suits your profile.`);
      await this.tool(w, 'update_cart', { dish_id: line.dish_id, quantity: 0 }, () => this.backend.setQuantity(userId, line.dish_id, 0), () => `Removed ${line.name}`);
      const added = await this.tool(w, 'add_to_cart', { dish_id: alt.id, quantity: line.quantity }, () => this.backend.addToCart(userId, alt.id, line.quantity), (c) => `Added ${alt.name}, cart ₹${c.total}`);
      if (!added.ok) return w.say(added.error.message);
      await w.emit({ type: 'cart', cart: added.value });
      await w.say(`Swapped **${line.name}** (spice ${line.spice_level}) for **${alt.name}** (spice ${alt.spice_level}), ₹${alt.price}. `);
      return this.previewAndAsk(w, userId, conv);
    }

    if (/\b(remove|hata do|delete)\b/.test(t)) {
      const line = cart.items.find((i) => t.includes(i.name.toLowerCase())) ?? (cart.items.length === 1 ? cart.items[0] : undefined);
      if (!line) {
        conv.askedLastTurn = true;
        return w.say(cart.items.length ? `Which one should I remove: ${cart.items.map((i) => `**${i.name}**`).join(' or ')}?` : 'Your cart is already empty.');
      }
      const r = await this.tool(w, 'update_cart', { dish_id: line.dish_id, quantity: 0 }, () => this.backend.setQuantity(userId, line.dish_id, 0), () => `Removed ${line.name}`);
      if (r.ok) await w.emit({ type: 'cart', cart: r.value });
      return w.say(`Removed **${line.name}**.`);
    }

    if (/\b(track|where is my order|status)\b/.test(t)) {
      const r = await this.tool(w, 'track_order', {}, () => this.backend.track(userId), (v) => `${v.status}, ${v.minutes_remaining} min left`);
      if (!r.ok) return w.say("You don't have any orders yet.");
      const v = r.value;
      await w.emit({ type: 'order-status', order_id: v.order.id, status: v.status, at: v.timeline[v.timeline.length - 1]!.at, order: null });
      return w.say(v.status === 'DELIVERED' ? 'That order has been delivered. Enjoy!' : `It is ${v.status.toLowerCase().replace(/_/g, ' ')}, about ${v.minutes_remaining} minutes to go.`);
    }

    if (/\bcancel\b/.test(t)) {
      const latest = this.backend.orderIds(userId)[0];
      if (!latest) return w.say('There is no order to cancel.');
      const r = await this.tool(w, 'cancel_order', { order_id: latest }, () => this.backend.cancel(userId, latest), () => 'Cancelled');
      if (!r.ok) return w.say(r.error.message);
      await w.emit({ type: 'order-status', order_id: latest, status: 'CANCELLED', at: r.value.order.cancelled_at!, order: r.value.order });
      return w.say('Cancelled. Nothing will be delivered.');
    }

    if (/\b(preview|checkout|review)\b/.test(t)) {
      if (!cart.items.length) {
        conv.askedLastTurn = true;
        return w.say('Your cart is empty, so there is nothing to preview yet. What would you like?');
      }
      return this.previewAndAsk(w, userId, conv);
    }

    const intent = parseIntent(text);
    if (isVague(intent) && intent.people === undefined) {
      if (!wasAsked) {
        conv.askedLastTurn = true;
        return w.say('Happy to help. What are you in the mood for: a cuisine, a dish, something spicy or mild, or a price limit?');
      }
      await w.say("I'll go with a top-rated pick near you that suits your profile. ");
    }
    return this.findAndPreview(w, userId, conv, intent, text);
  }

  private async findAndPreview(w: EventWriter, userId: string, conv: ConversationState, intent: Intent, text: string): Promise<void> {
    const t = text.toLowerCase();
    // A named dish? Try it first, so a blocked dish shows in the trace.
    let named: { id: string; name: string; restaurantId: string } | null = null;
    for (const [id, d] of dishById) {
      const r = restaurantById.get(d.restaurant_id)!;
      if (!this.backend.isOpen(r) || r.city !== this.backend.userCity(userId)) continue;
      if (t.includes(d.name.toLowerCase()) && (!named || d.name.length > named.name.length)) named = { id, name: d.name, restaurantId: r.id };
    }
    if (named) {
      const n = named;
      const added = await this.tool(w, 'add_to_cart', { dish_id: n.id, quantity: intent.people ?? 1 }, () => this.backend.addToCart(userId, n.id, intent.people ?? 1, true), (c) => `Added ${n.name}, cart ₹${c.total}`);
      if (added.ok) {
        await w.emit({ type: 'cart', cart: added.value });
        await w.say(`Added **${n.name}** from ${restaurantById.get(n.restaurantId)!.name}. `);
        return this.previewAndAsk(w, userId, conv);
      }
      await w.say(`I can't add **${n.name}**: ${added.error.message.split(': ').slice(1).join(': ') || added.error.message} `);
      intent = { ...intent, tokens: [], cuisine: restaurantById.get(n.restaurantId)!.cuisine };
      await w.say('Here is a safe alternative instead. ');
    }

    const args: Record<string, unknown> = {};
    if (intent.tokens.length) args.query = intent.tokens.join(' ');
    if (intent.cuisine) args.cuisine = intent.cuisine;
    if (intent.maxPrice !== undefined) args.max_price = intent.maxPrice;
    if (intent.minSpice !== undefined) args.min_spice = intent.minSpice;
    if (intent.maxSpice !== undefined) args.max_spice = intent.maxSpice;
    const run = (a: Record<string, unknown>) =>
      this.tool(
        w,
        'search_restaurants',
        a,
        () => ({
          ok: true as const,
          value: this.backend.search(userId, {
            query: a.query as string | undefined,
            cuisine: a.cuisine as string | undefined,
            maxPrice: a.max_price as number | undefined,
            minSpice: a.min_spice as number | undefined,
            maxSpice: a.max_spice as number | undefined,
          }),
        }),
        (v) => `${v.total_matches} restaurant${v.total_matches === 1 ? '' : 's'}${v.blocked_matches.length ? `, ${v.blocked_matches.length} blocked for your profile` : ''}`,
      );
    let found = await run(args);
    let relaxed: string | null = null;
    if (found.ok && !found.value.restaurants.length && intent.minSpice === SPICY_MIN) {
      relaxed = `nothing at spice ${SPICY_MIN}+, so I relaxed it to ${SPICY_RELAXED_MIN}+`;
      found = await run({ ...args, min_spice: SPICY_RELAXED_MIN });
    }
    if (found.ok && !found.value.restaurants.length && args.query) {
      const reason = found.value.empty_reason ?? 'Nothing matched.';
      await w.say(`${reason.replace(/\.$/, '')}: no **${args.query as string}** for you nearby. `);
      relaxed = `no ${args.query as string} available, so this is the closest safe pick`;
      const { query: _q, ...rest } = args;
      found = await run(rest);
    }
    if (!found.ok || !found.value.restaurants.length) {
      return w.say(`${found.ok ? (found.value.empty_reason ?? 'Nothing matched.') : found.error.message} Try a different dish, cuisine or price.`);
    }
    const top = found.value.restaurants.find((r) => r.matching_dishes.length) ?? found.value.restaurants[0]!;
    const menu = await this.tool(w, 'get_menu', { restaurant_id: top.id }, () => this.backend.menu(userId, top.id), (m) => `${m.dishes.length} dishes, ${m.dishes.filter((d) => d.orderable).length} safe for you`);
    if (!menu.ok) return w.say(menu.error.message);
    const pick =
      top.matching_dishes[0] ??
      menu.value.dishes.filter((d) => d.orderable && (intent.maxPrice === undefined || d.price <= intent.maxPrice)).sort((a, b) => b.rating - a.rating)[0];
    if (!pick) return w.say(`Nothing at ${top.name} suits your profile right now.`);
    const qty = intent.people ?? 1;
    const cart = this.backend.cart(userId);
    const replace = !!cart.restaurant && cart.restaurant.id !== top.id;
    const added = await this.tool(w, 'add_to_cart', { dish_id: pick.id, quantity: qty, ...(replace ? { replace_cart: true } : {}) }, () => this.backend.addToCart(userId, pick.id, qty, replace), (c) => `Added ${pick.name} × ${qty}, cart ₹${c.total}`);
    if (!added.ok) return w.say(added.error.message);
    await w.emit({ type: 'cart', cart: added.value });
    const why: string[] = [];
    if (intent.minSpice !== undefined) why.push(`spice ${pick.spice_level}/5`);
    if (intent.maxSpice !== undefined) why.push('mild');
    if (intent.maxPrice !== undefined) why.push(`₹${pick.price}, under your ₹${intent.maxPrice}`);
    why.push(`rated ${pick.rating}`);
    const profile = this.backend.profileOf(userId);
    if (profile.allergens.length) why.push(`no ${profile.allergens.map((a) => a.replace('_', ' ')).join(' or ')}`);
    await w.say(
      `How about **${pick.name}**${qty > 1 ? ` × ${qty}` : ''} from **${top.name}**? ${why.join(', ')}; about ${pick.eta.total} min.${relaxed ? ` Note: ${relaxed}.` : ''}${replace ? ` I replaced the items from ${cart.restaurant!.name}.` : ''} `,
    );
    return this.previewAndAsk(w, userId, conv);
  }

  private async previewAndAsk(w: EventWriter, userId: string, conv: ConversationState): Promise<void> {
    const r = await this.tool(w, 'preview_order', {}, () => this.backend.preview(userId), (p: PreviewOrderOutput) => `₹${p.total}, ${p.eta.total} min${p.high_value ? ', high value' : ''}`);
    if (!r.ok) return w.say(`I can't prepare that order: ${r.error.message}`);
    const p = r.value;
    await w.emit({ type: 'preview', stage: 'first', preview: p });
    conv.pending = { confirmationId: p.confirmation_id, stage: 'first' };
    const notes: string[] = [];
    if (p.budget_exceeded) notes.push(`Heads up: that is ₹${p.budget_delta} over your budget.`);
    if (p.high_value) notes.push('It is above ₹2,000, so I will ask you twice.');
    await w.say(`${notes.join(' ')} Shall I place it? Say **yes** or tap Confirm.`.trim());
  }
}
