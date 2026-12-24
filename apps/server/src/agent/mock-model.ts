import type { LanguageModel } from 'ai';
import { parseIntentRules } from './intent';
import { parseTurnContext, type TurnContext } from './prompt';

// LLM_PROVIDER=mock: a small deterministic, rule-based language model for
// local demos and browser tests when no LLM key is available. It is NOT an
// LLM: it reads the app's turn context and the tool results of this turn and
// picks the next tool call by fixed rules. usage.model is "mock" so the UI
// and any trace show plainly that no real model ran. It is only used when
// LLM_PROVIDER=mock is set explicitly; it is never a fallback.

export const MOCK_MODEL_ID = 'mock';

type V4 = Extract<Exclude<LanguageModel, string>, { specificationVersion: 'v4' }>;
export type V4CallOptions = Parameters<V4['doGenerate']>[0];
export type V4GenerateResult = Awaited<ReturnType<V4['doGenerate']>>;
export type V4StreamPart = Awaited<ReturnType<V4['doStream']>>['stream'] extends ReadableStream<infer P> ? P : never;
type Content = V4GenerateResult['content'][number];

export interface ToolStep {
  name: string;
  input: Record<string, unknown>;
  output: Record<string, unknown>;
}

const usage = (prompt: string, out: string): V4GenerateResult['usage'] => ({
  inputTokens: { total: Math.ceil(prompt.length / 4), noCache: Math.ceil(prompt.length / 4), cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: Math.ceil(out.length / 4), text: Math.ceil(out.length / 4), reasoning: undefined },
});

export function readPrompt(options: V4CallOptions): { system: string; lastUser: string; steps: ToolStep[]; all: string } {
  let system = '';
  let lastUserIndex = -1;
  options.prompt.forEach((m, i) => {
    if (m.role === 'system') system += m.content;
    if (m.role === 'user') lastUserIndex = i;
  });
  const userMsg = lastUserIndex >= 0 ? options.prompt[lastUserIndex] : undefined;
  const lastUser =
    userMsg && userMsg.role === 'user' ? userMsg.content.map((p) => (p.type === 'text' ? p.text : '')).join(' ') : '';
  const calls = new Map<string, { name: string; input: Record<string, unknown> }>();
  const steps: ToolStep[] = [];
  for (const m of options.prompt.slice(lastUserIndex + 1)) {
    if (m.role === 'assistant') {
      for (const p of m.content) {
        if (p.type === 'tool-call') {
          const input = typeof p.input === 'string' ? (JSON.parse(p.input) as Record<string, unknown>) : ((p.input ?? {}) as Record<string, unknown>);
          calls.set(p.toolCallId, { name: p.toolName, input });
        }
      }
    }
    if (m.role === 'tool') {
      for (const p of m.content) {
        if (p.type !== 'tool-result') continue;
        const call = calls.get(p.toolCallId);
        const out = p.output;
        let value: Record<string, unknown> = {};
        if (out.type === 'json' || out.type === 'error-json') value = (out.value ?? {}) as Record<string, unknown>;
        else if (out.type === 'text' || out.type === 'error-text') {
          try {
            value = JSON.parse(out.value) as Record<string, unknown>;
          } catch {
            value = { error: { code: 'INTERNAL', message: out.value } };
          }
        }
        steps.push({ name: call?.name ?? p.toolName, input: call?.input ?? {}, output: value });
      }
    }
  }
  return { system, lastUser, steps, all: JSON.stringify(options.prompt) };
}

type Action = { kind: 'tool'; name: string; input: Record<string, unknown> } | { kind: 'text'; text: string };

const tool = (name: string, input: Record<string, unknown> = {}): Action => ({ kind: 'tool', name, input });
const say = (text: string): Action => ({ kind: 'text', text });

interface DishLike {
  id: string;
  name: string;
  price: number;
  spice_level: number;
  eta?: { total: number };
  orderable?: boolean;
  allergens?: string[];
}

function errorOf(output: Record<string, unknown>): { code: string; message: string } | null {
  const e = output.error as { code?: string; message?: string } | undefined;
  return e && typeof e.code === 'string' ? { code: e.code, message: e.message ?? e.code } : null;
}

function hi(ctx: TurnContext | null, en: string, hinglish: string): string {
  return ctx?.language === 'hinglish' ? hinglish : en;
}

function previewText(ctx: TurnContext | null, p: Record<string, unknown>): string {
  const items = (p.items as { name: string; quantity: number }[] | undefined) ?? [];
  const eta = (p.eta as { total: number } | undefined)?.total;
  const list = items.map((i) => `${i.quantity} x ${i.name}`).join(', ');
  const budget = p.budget_exceeded ? hi(ctx, ` This is ₹${String(p.budget_delta)} over your budget.`, ` Ye aapke budget se ₹${String(p.budget_delta)} zyada hai.`) : '';
  const high = p.high_value ? hi(ctx, ' The total is above ₹2,000, so I will ask you to confirm twice.', ' Total ₹2,000 se upar hai, isliye do baar confirm karna hoga.') : '';
  const assumption = ctx?.assumption ? `${ctx.assumption} ` : '';
  return (
    assumption +
    hi(
      ctx,
      `Here is your order: ${list}. Total ₹${String(p.total)}, arriving in about ${String(eta)} minutes.${budget}${high} Reply "yes" or tap Confirm to place it.`,
      `Aapka order: ${list}. Total ₹${String(p.total)}, lagbhag ${String(eta)} minute mein.${budget}${high} Order karne ke liye "haan" likhiye ya Confirm dabaiye.`,
    )
  );
}

/** Pick a dish from search results that fits the limits; cheapest-first when a total limit exists. */
function pickFromSearch(output: Record<string, unknown>, ctx: TurnContext | null): { dish: DishLike; restaurant: string } | null {
  const restaurants = (output.restaurants as { name: string; is_open: boolean; matching_dishes: DishLike[] }[] | undefined) ?? [];
  const qty = Math.max(1, ctx?.intent.quantity ?? 1);
  const maxTotal = ctx?.constraints.maxTotal;
  const candidates: { dish: DishLike; restaurant: string }[] = [];
  for (const r of restaurants) {
    if (!r.is_open) continue;
    for (const d of r.matching_dishes) {
      if (maxTotal !== undefined && d.price * qty > maxTotal) continue;
      if (ctx?.constraints.maxEta !== undefined && d.eta && d.eta.total > ctx.constraints.maxEta) continue;
      candidates.push({ dish: d, restaurant: r.name });
    }
  }
  return candidates[0] ?? null;
}

/** Chat-only exclusions are checked by add_to_cart, not by get_menu's orderable flag; the mock skips obvious hits to avoid a wasted call. */
function avoidsChatAllergens(d: DishLike, extra: readonly string[]): boolean {
  const words = new Set(extra.flatMap((a) => (a === 'nuts' ? ['peanut', 'tree_nut'] : [a.replace(/s$/, '').replace(' ', '_')])));
  return !(d.allergens ?? []).some((a) => words.has(a));
}

/** A dish from one restaurant's menu for a new order: safe, within the limits, matching the named dish words when there are any. */
function pickFromMenu(menu: Record<string, unknown>, ctx: TurnContext | null): DishLike | null {
  const c = ctx?.constraints;
  const qty = Math.max(1, ctx?.intent.quantity ?? 1);
  const words = (ctx?.intent.dish ?? '').toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  const dishes = ((menu.dishes as DishLike[] | undefined) ?? []).filter(
    (d) =>
      d.orderable &&
      avoidsChatAllergens(d, c?.extraAllergens ?? []) &&
      (c?.maxTotal === undefined || d.price * qty <= c.maxTotal) &&
      (c?.maxEta === undefined || !d.eta || d.eta.total <= c.maxEta) &&
      (c?.minSpice === undefined || d.spice_level >= c.minSpice) &&
      (c?.maxSpice === undefined || d.spice_level <= c.maxSpice),
  );
  if (!words.length) return dishes[0] ?? null;
  return dishes.find((d) => words.some((w) => d.name.toLowerCase().includes(w))) ?? null;
}

function swapCandidate(menu: Record<string, unknown>, excludeId: string | undefined, milder: boolean, extra: readonly string[] = []): DishLike | null {
  const dishes = ((menu.dishes as DishLike[] | undefined) ?? []).filter((d) => d.orderable && d.id !== excludeId && avoidsChatAllergens(d, extra));
  const sorted = [...dishes].sort((a, b) => (milder ? a.spice_level - b.spice_level : b.spice_level - a.spice_level) || a.price - b.price);
  return sorted[0] ?? null;
}

export function decideMockAction(options: V4CallOptions): Action {
  const { system, lastUser, steps } = readPrompt(options);
  const ctx = parseTurnContext(system);
  const intent = ctx?.intent ?? parseIntentRules(lastUser);
  const last = steps[steps.length - 1];
  const c = ctx?.constraints;

  if (!last) {
    switch (intent.kind) {
      case 'track':
        return tool('track_order');
      case 'cancel':
        return tool('track_order');
      case 'edit': {
        const target = ctx?.edit_target;
        if (!target) return say(hi(ctx, 'Which item should I change?', 'Kaunsa item badlun?'));
        if (intent.edit_action === 'remove') return tool('update_cart', { dish_id: target.dish_id, quantity: 0 });
        if (intent.edit_action === 'increase') return tool('update_cart', { dish_id: target.dish_id, quantity: Math.min(50, target.quantity + 1) });
        if (intent.edit_action === 'set_quantity' && intent.quantity !== null) return tool('update_cart', { dish_id: target.dish_id, quantity: intent.quantity });
        const rid = ctx?.cart.restaurant?.id;
        if (rid) {
          return tool('get_menu', {
            restaurant_id: rid,
            ...(c?.maxSpice !== undefined ? { max_spice: c.maxSpice } : {}),
            ...(c?.minSpice !== undefined ? { min_spice: c.minSpice } : {}),
          });
        }
        return say(hi(ctx, 'Your cart is empty. What would you like?', 'Cart khaali hai. Kya chahiye?'));
      }
      case 'order':
      case 'usual': {
        // A restaurant the user named, resolved by the app: choose from its menu only.
        if (ctx?.restaurant) {
          return tool('get_menu', {
            restaurant_id: ctx.restaurant.id,
            ...(c?.maxSpice !== undefined ? { max_spice: c.maxSpice } : {}),
            ...(c?.minSpice !== undefined ? { min_spice: c.minSpice } : {}),
          });
        }
        const args: Record<string, unknown> = { sort: c?.maxEta !== undefined ? 'eta' : c?.maxTotal !== undefined ? 'price' : 'rating', limit: 10 };
        if (intent.dish) args.query = intent.dish;
        else if (!intent.cuisine && intent.course) args.query = intent.course === 'dessert' ? 'dessert' : undefined;
        if (c?.cuisine) args.cuisine = c.cuisine;
        if (c?.maxTotal !== undefined) args.max_price = c.maxTotal;
        if (c?.maxEta !== undefined) args.max_eta_minutes = c.maxEta;
        if (c?.minSpice !== undefined) args.min_spice = c.minSpice;
        if (c?.maxSpice !== undefined) args.max_spice = c.maxSpice;
        if (args.query === undefined) delete args.query;
        return tool('search_restaurants', args);
      }
      default:
        return say(
          hi(
            ctx,
            'I can find dishes, build your cart and prepare an order for you to confirm. Tell me a dish, a cuisine, a price limit or how fast you need it.',
            'Main dish dhoondh kar cart bana sakta hoon aur order preview dikha sakta hoon. Koi dish, cuisine, price limit ya time bataiye.',
          ),
        );
    }
  }

  const err = errorOf(last.output);
  switch (last.name) {
    case 'search_restaurants': {
      if (err) return say(err.message);
      const pick = pickFromSearch(last.output, ctx);
      // Empty with a hint that removes a non-safety filter (query, rating): try once without it.
      const relax = ((last.output.relaxation_hints as string[] | undefined) ?? [])
        .map((h) => /^Remove (query|min_rating)$/.exec(h)?.[1])
        .find(Boolean);
      if (!pick && relax && steps.filter((s) => s.name === 'search_restaurants').length === 1) {
        const retry = { ...last.input };
        delete retry[relax];
        return tool('search_restaurants', retry);
      }
      if (!pick) {
        const reason = (last.output.empty_reason as string | null) ?? hi(ctx, 'Nothing matches all of that.', 'Sab conditions ke saath kuch nahi mila.');
        const hints = (last.output.relaxation_hints as string[] | undefined) ?? [];
        const hint = hints.length ? hi(ctx, ` I could try again if you ${hints[0]!.toLowerCase()}.`, ` Agar aap "${hints[0]}" karein to dobara dekh sakta hoon.`) : '';
        return say(hi(ctx, `Sorry, I couldn't find a match. ${reason}${hint} Would you like something else?`, `Maaf kijiye, match nahi mila. ${reason}${hint} Kuch aur try karein?`));
      }
      return tool('add_to_cart', { dish_id: pick.dish.id, quantity: Math.max(1, ctx?.intent.quantity ?? 1), ...(ctx?.replace_cart_allowed ? { replace_cart: true } : {}) });
    }
    case 'get_menu': {
      if (err) return say(err.message);
      const target = ctx?.edit_target;
      if (intent.kind !== 'edit' || !target) {
        const name = (last.output.restaurant as { name?: string } | undefined)?.name ?? ctx?.restaurant?.name ?? 'that restaurant';
        const pick = pickFromMenu(last.output, ctx);
        if (!pick) {
          const what = intent.dish ? intent.dish : hi(ctx, 'anything that fits', 'kuch fit hone wala');
          return say(hi(ctx, `${name} has no ${what} that is safe for you and fits. Want something else from ${name}, or should I look at another restaurant?`, `${name} mein ${what} nahi mila jo aapke liye safe ho. ${name} se kuch aur chalega, ya doosra restaurant dekhun?`));
        }
        return tool('add_to_cart', { dish_id: pick.id, quantity: Math.max(1, ctx?.intent.quantity ?? 1), ...(ctx?.replace_cart_allowed ? { replace_cart: true } : {}) });
      }
      const next = swapCandidate(last.output, target?.dish_id, intent.spice === 'less' || c?.maxSpice !== undefined, c?.extraAllergens ?? []);
      if (!next || !target) return say(hi(ctx, 'I could not find another safe dish there that fits.', 'Wahan koi aur safe dish nahi mili.'));
      return tool('add_to_cart', { dish_id: next.id, quantity: target.quantity });
    }
    case 'update_cart': {
      if (err) return say(err.message);
      const cart = last.output.cart as { items: unknown[] } | undefined;
      if (cart && cart.items.length === 0) return say(hi(ctx, 'Done, your cart is now empty. What would you like instead?', 'Ho gaya, cart khaali hai. Aur kya chahiye?'));
      return tool('preview_order');
    }
    case 'add_to_cart': {
      if (err?.code === 'CART_RESTAURANT_CONFLICT') {
        return say(hi(ctx, 'Your cart has dishes from another restaurant. Should I empty it and start a new cart?', 'Cart mein doosre restaurant ki dishes hain. Kya cart khaali karke naya shuru karun?'));
      }
      if (err) return say(hi(ctx, `I couldn't add that: ${err.message}`, `Ye add nahi ho paya: ${err.message}`));
      // A swap: the replacement is in, now remove the old line.
      const target = ctx?.edit_target;
      if (intent.kind === 'edit' && target && !steps.some((s) => s.name === 'update_cart')) return tool('update_cart', { dish_id: target.dish_id, quantity: 0 });
      return tool('preview_order');
    }
    case 'preview_order': {
      if (err) return say(hi(ctx, `I couldn't prepare the preview: ${err.message}`, `Preview nahi ban paya: ${err.message}`));
      return say(previewText(ctx, last.output));
    }
    case 'track_order': {
      if (err) return say(hi(ctx, `You have no order to show: ${err.message}`, `Koi order nahi mila: ${err.message}`));
      const order = last.output.order as { id: string } | undefined;
      if (intent.kind === 'cancel' && order && !steps.some((s) => s.name === 'cancel_order')) return tool('cancel_order', { order_id: order.id });
      return say(
        hi(
          ctx,
          `Your order ${order?.id ?? ''} is ${String(last.output.status)}, about ${String(last.output.minutes_remaining)} minutes to go.`,
          `Aapka order ${order?.id ?? ''} abhi ${String(last.output.status)} hai, lagbhag ${String(last.output.minutes_remaining)} minute baaki.`,
        ),
      );
    }
    case 'cancel_order':
      if (err) return say(hi(ctx, `I couldn't cancel it: ${err.message}`, `Cancel nahi ho paya: ${err.message}`));
      return say(hi(ctx, 'Your order is cancelled.', 'Aapka order cancel ho gaya.'));
    default:
      return say(hi(ctx, 'Done.', 'Ho gaya.'));
  }
}

function extractionAnswer(options: V4CallOptions): string {
  const { all, lastUser } = readPrompt(options);
  const raw = lastUser || all;
  const m = /<message>\n?([\s\S]*?)\n?<\/message>/.exec(raw);
  return JSON.stringify(parseIntentRules(m?.[1] ?? raw));
}

let callCounter = 0;

/** The deterministic mock model (LanguageModelV4). */
export function createMockModel(): V4 {
  const generate = async (options: V4CallOptions): Promise<V4GenerateResult> => {
    const prompt = JSON.stringify(options.prompt);
    if (options.responseFormat?.type === 'json') {
      const text = extractionAnswer(options);
      return { content: [{ type: 'text', text }], finishReason: { unified: 'stop', raw: 'stop' }, usage: usage(prompt, text), warnings: [] };
    }
    const action = decideMockAction(options);
    if (action.kind === 'tool') {
      const input = JSON.stringify(action.input);
      const content: Content = { type: 'tool-call', toolCallId: `mock_call_${++callCounter}`, toolName: action.name, input };
      return { content: [content], finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage: usage(prompt, input), warnings: [] };
    }
    return { content: [{ type: 'text', text: action.text }], finishReason: { unified: 'stop', raw: 'stop' }, usage: usage(prompt, action.text), warnings: [] };
  };
  return {
    specificationVersion: 'v4',
    provider: 'mock',
    modelId: MOCK_MODEL_ID,
    supportedUrls: {},
    doGenerate: generate,
    doStream: async (options: V4CallOptions) => {
      const result = await generate(options);
      const parts: V4StreamPart[] = [{ type: 'stream-start', warnings: [] }];
      for (const c of result.content) {
        if (c.type === 'text') {
          parts.push({ type: 'text-start', id: 't1' });
          // Word-sized deltas so the UI streams like a real model.
          for (const piece of c.text.match(/\S+\s*/g) ?? [c.text]) parts.push({ type: 'text-delta', id: 't1', delta: piece });
          parts.push({ type: 'text-end', id: 't1' });
        } else parts.push(c as V4StreamPart);
      }
      parts.push({ type: 'finish', usage: result.usage, finishReason: result.finishReason });
      const stream = new ReadableStream<V4StreamPart>({
        start(controller) {
          for (const p of parts) controller.enqueue(p);
          controller.close();
        },
      });
      return { stream };
    },
  };
}
