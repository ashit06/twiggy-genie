import { generateText, isStepCount, jsonSchema, Output, streamText, tool, type ModelMessage, type ToolSet } from 'ai';
import {
  ChatStreamEventSchema,
  MAX_AGENT_STEPS,
  MODEL_TOOL_NAMES,
  domainError,
  type AgentState,
  type AuthService,
  type Cart,
  type CatalogService,
  type ChatStreamEvent,
  type Clock,
  type DomainError,
  type GetProfileOutput,
  type GuardrailService,
  type IdGenerator,
  type OrderService,
  type PreviewOrderOutput,
  type ToolName,
} from '@twiggy/contracts';
import { classifyConsent } from './consent';
import { checkPreview, constraintSearchArgs, emptyCart, nextConstraints, type Violation } from './constraints';
import { decideAskOrAct, type Decision, type RestaurantLookup } from './decide';
import { IntentSchema, detectLanguage, mergeIntents, parseIntentRules, type Intent } from './intent';
import type { McpConnector, ToolCallResult, ToolSession } from './mcp-client';
import { buildInstructions, cartSummary, extractionPrompt, type TurnContext } from './prompt';
import { safeModelErrorFields } from './llm-errors';
import { computeCost, providerCostOf, type ModelChain, type ResolvedModel } from './providers';
import type { Timers } from './rate-limiter';
import { isModelBusy, ModelRouter, type WaitNotice } from './resilient-model';
import type { Conversation, ConversationStore, MessagePart } from './store';
import { computeUsual, rankByCuisine, timeOfDayHint } from './suggest';
import { traceRestaurants, toolSummary } from './trace';

/** Spread into a tool-end event: the key is left out when there is nothing to list. */
const withRestaurants = (restaurants: ReturnType<typeof traceRestaurants>) => (restaurants ? { restaurants } : {});

// The Genie turn (LLD 8.2). The model proposes; code decides:
//  - place_order is never offered to the model. Code calls it after a
//    whole-message "yes" (classifyConsent) or the Confirm button, bound to
//    the confirmation id of the latest preview.
//  - Search and add arguments are tightened in code with the conversation's
//    extra exclusions; nothing the user or model says can loosen the profile.
//  - Every tool goes through our own /mcp as the user (HLD D4).

export interface GenieDeps {
  connector: McpConnector;
  auth: Pick<AuthService, 'createInternalToken'>;
  orders: Pick<OrderService, 'list'>;
  catalog: Pick<CatalogService, 'getDish' | 'getRestaurant'>;
  guardrails: Pick<GuardrailService, 'isDietAllowed'>;
  store: ConversationStore;
  models: ModelChain;
  clock: Clock;
  ids: IdGenerator;
  /** USD per million tokens, for cost when the provider gives none. */
  price?: { input: number; output: number } | null;
  /** Time limit for the structured intent call; the rule parser is used when it runs out. */
  extractTimeoutMs?: number;
  historyLimit?: number;
  /**
   * Per-call resilience (resilient-model.ts): the most a turn waits in total
   * for a rate-limited model, and optional client-side pacing per model.
   */
  resilience?: { maxWaitMs?: number; maxRpm?: number | null; timers?: Timers };
  /** Log sink. Callers must only ever receive the safe fields built here, never prompts, bodies or keys. */
  log?: (message: string, details?: Record<string, unknown>) => void;
}

/** Trace step shown while Genie waits for a rate-limited model (a tool-start/tool-end pair, not a tool). */
export const MODEL_WAIT_STEP = 'waiting_for_ai';
const WAIT_NOTICE_MIN_MS = 1000;

export type Emit = (event: ChatStreamEvent) => void;

export interface TurnUser {
  userId: string;
  isEval: boolean;
}

export interface TurnOptions {
  /** Aborts the turn's model calls and any wait (for example when the client disconnects). */
  signal?: AbortSignal;
}

type ModelToolResult = Record<string, unknown>;

const PLACED_CLAIM =
  /\b(order (has been|is|was) (placed|confirmed|booked)|i('ve| have) (placed|booked|confirmed) (your|the) order|your order is on (its|the) way|order placed)\b|\border (ho gaya|place ho gaya|kar diya)\b/i;

/** Text a model might write that claims an order exists when none was placed this turn. */
export const claimsOrderPlaced = (text: string) => PLACED_CLAIM.test(text);

const t = (lang: 'en' | 'hinglish', en: string, hi: string) => (lang === 'hinglish' ? hi : en);

function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  if (typeof v === 'string') return v.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}

/** One running turn: stream, recorded parts, MCP session, usage. */
class Turn {
  readonly parts: MessagePart[] = [];
  reply = '';
  private sessionP: Promise<ToolSession> | null = null;
  tokens = { input: 0, output: 0 };
  providerCost = 0;
  sawProviderCost = false;
  usedModel: ResolvedModel | null = null;
  /** Every model that answered a call this turn, in order of first use. */
  readonly servedLabels: string[] = [];
  readonly started: number;

  constructor(
    readonly deps: GenieDeps,
    readonly user: TurnUser,
    readonly conversation: Conversation,
    readonly messageId: string,
    private readonly sink: Emit,
    /** Arrival number of the request this turn answers (see Genie.arrivals). */
    readonly arrival: number = 0,
    readonly signal?: AbortSignal,
  ) {
    this.started = Date.now();
  }

  get state(): AgentState {
    return this.conversation.state;
  }

  emit(event: ChatStreamEvent): void {
    const parsed = ChatStreamEventSchema.parse(event);
    if (parsed.type !== 'text-delta' && parsed.type !== 'start' && parsed.type !== 'done') {
      this.parts.push({ type: 'event', event: parsed as unknown as Record<string, unknown> });
    }
    this.sink(parsed);
  }

  say(text: string): void {
    if (!text) return;
    const sep = this.reply && !/\s$/.test(this.reply) ? ' ' : '';
    this.reply += sep + text;
    this.sink({ type: 'text-delta', delta: sep + text });
  }

  delta(text: string): void {
    this.reply += text;
    this.sink({ type: 'text-delta', delta: text });
  }

  session(): Promise<ToolSession> {
    if (!this.sessionP) {
      this.sessionP = (async () => {
        const token = await this.deps.auth.createInternalToken(this.user.userId);
        if (!token.ok) throw new Error(`internal token: ${token.error.code}`);
        return this.deps.connector.connect(token.value.token);
      })();
    }
    return this.sessionP;
  }

  async close(): Promise<void> {
    if (!this.sessionP) return;
    try {
      await (await this.sessionP).close();
    } catch {
      /* closing is best effort */
    }
  }

  /** Call a tool through /mcp. `trace: false` keeps housekeeping reads out of the visible trace. */
  async call(name: ToolName, args: Record<string, unknown>, opts: { trace?: boolean; callId?: string } = {}): Promise<ToolCallResult> {
    const trace = opts.trace ?? true;
    const callId = opts.callId ?? this.deps.ids.id('call');
    const t0 = Date.now();
    if (trace) this.emit({ type: 'tool-start', call_id: callId, name, args });
    let result: ToolCallResult;
    try {
      result = await (await this.session()).call(name, args);
    } catch (error) {
      this.deps.log?.('tool call failed', { name, message: error instanceof Error ? error.message.slice(0, 200) : String(error) });
      result = { ok: false, error: domainError('INTERNAL', 'The tool could not be reached. Nothing was changed by this call.') };
    }
    if (trace) {
      this.emit({
        type: 'tool-end',
        call_id: callId,
        name,
        ok: result.ok,
        ms: Date.now() - t0,
        summary: toolSummary(name, args, result),
        error_code: result.ok ? null : result.error.code,
        ...withRestaurants(traceRestaurants(name, result)),
      });
    }
    return result;
  }

  /** A blocked call decided in code (never reached /mcp), shown in the trace like any other. */
  refuse(name: string, args: Record<string, unknown>, error: DomainError, callId?: string): ToolCallResult {
    const id = callId ?? this.deps.ids.id('call');
    this.emit({ type: 'tool-start', call_id: id, name, args });
    const result: ToolCallResult = { ok: false, error };
    this.emit({ type: 'tool-end', call_id: id, name, ok: false, ms: 0, summary: toolSummary(name, args, result), error_code: error.code });
    return result;
  }

  served(model: ResolvedModel): void {
    this.usedModel = model;
    if (!this.servedLabels.includes(model.label)) this.servedLabels.push(model.label);
  }

  /** A visible trace step while a model call waits for a rate limit to pass, so the screen is never dead. */
  waitStarted(notice: WaitNotice): ((end: { ok: boolean; waitedMs: number }) => void) | undefined {
    if (notice.ms < WAIT_NOTICE_MIN_MS) return undefined;
    const callId = this.deps.ids.id('call');
    const seconds = Math.ceil(notice.ms / 1000);
    const why = notice.reason === 'pacing' ? 'pacing its requests' : notice.reason === 'overloaded' ? 'overloaded' : 'at its rate limit';
    this.emit({ type: 'tool-start', call_id: callId, name: MODEL_WAIT_STEP, args: { model: notice.model, reason: notice.reason, seconds } });
    return ({ ok, waitedMs }) =>
      this.emit({
        type: 'tool-end',
        call_id: callId,
        name: MODEL_WAIT_STEP,
        ok,
        ms: waitedMs,
        summary: ok ? `Genie's AI was ${why}; waited ${Math.round(waitedMs / 1000)} s` : `Genie's AI is still ${why}`,
        error_code: ok ? null : 'RATE_LIMITED',
      });
  }

  addUsage(input: number | undefined, output: number | undefined, metadata: unknown): void {
    this.tokens.input += input ?? 0;
    this.tokens.output += output ?? 0;
    const cost = providerCostOf(metadata);
    if (cost !== null) {
      this.providerCost += cost;
      this.sawProviderCost = true;
    }
  }

  emitUsage(): void {
    if (!this.usedModel) return;
    const total = this.tokens.input + this.tokens.output;
    this.emit({
      type: 'usage',
      tokens: { input: this.tokens.input, output: this.tokens.output, total },
      cost: computeCost(this.tokens, this.deps.price ?? null, this.sawProviderCost ? this.providerCost : null),
      ms: Date.now() - this.started,
      model: this.servedLabels.length > 1 ? this.servedLabels.join(' + ') : this.usedModel.label,
    });
  }
}

export class Genie {
  private readonly locks = new Map<string, Promise<unknown>>();
  /**
   * Every chat or confirm request gets an arrival number when it reaches the
   * Genie, before it waits for the conversation lock. When a turn shows the
   * second (high-value) card, the latest arrival number is recorded here.
   * Consent is accepted at stage 'second' only from a request that arrived
   * after that card was sent, so a double click or a repeated "yes" sent
   * before the second card existed can never skip it. In-memory on purpose:
   * after a restart there are no requests in flight.
   */
  private arrivals = 0;
  private readonly secondCardAt = new Map<string, number>();
  /** Shared by every turn in the process: cooldowns and pacing are per model, not per user. */
  private readonly router: ModelRouter | null;

  constructor(private readonly deps: GenieDeps) {
    const models = [deps.models.primary.ok ? deps.models.primary.value : null, deps.models.fallback].filter((m): m is ResolvedModel => m !== null);
    this.router = models.length ? new ModelRouter(models, { ...deps.resilience, log: deps.log }) : null;
  }

  /** Whether any model is usable. With none, chat answers LLM_UNAVAILABLE (no silent mock). */
  modelAvailable(): boolean {
    return this.deps.models.primary.ok || this.deps.models.fallback !== null;
  }

  unavailableReason(): string {
    return this.deps.models.primary.ok ? '' : this.deps.models.primary.reason;
  }

  /** Serialise turns per conversation so two tabs cannot interleave state. */
  private async locked<T>(conversationId: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.locks.get(conversationId) ?? Promise.resolve();
    const run = prev.catch(() => undefined).then(fn);
    this.locks.set(conversationId, run);
    try {
      return await run;
    } finally {
      if (this.locks.get(conversationId) === run) this.locks.delete(conversationId);
    }
  }

  async startConversation(userId: string, conversationId: string | undefined): Promise<Conversation | null> {
    if (conversationId) return this.deps.store.get(userId, conversationId);
    return this.deps.store.create(userId);
  }

  /** POST /api/chat. Always emits start first and done last. */
  async chat(user: TurnUser, conversationId: string, text: string, emit: Emit, opts: TurnOptions = {}): Promise<void> {
    const arrival = ++this.arrivals;
    await this.locked(conversationId, () => this.run(user, conversationId, emit, { kind: 'message', text }, arrival, opts.signal));
  }

  /** POST /api/chat/confirm: the Confirm button, same path as a typed yes, bound to the card's id. */
  async confirm(user: TurnUser, conversationId: string, confirmationId: string, emit: Emit, opts: TurnOptions = {}): Promise<void> {
    const arrival = ++this.arrivals;
    await this.locked(conversationId, () => this.run(user, conversationId, emit, { kind: 'confirm', confirmationId }, arrival, opts.signal));
  }

  private async run(
    user: TurnUser,
    conversationId: string,
    emit: Emit,
    input: { kind: 'message'; text: string } | { kind: 'confirm'; confirmationId: string },
    arrival: number,
    signal?: AbortSignal,
  ) {
    const conversation = await this.deps.store.get(user.userId, conversationId);
    const messageId = this.deps.ids.id('msg');
    emit({ type: 'start', conversation_id: conversationId, message_id: messageId });
    if (!conversation) {
      emit({ type: 'error', code: 'NOT_FOUND', message: 'No such conversation.', retryable: false });
      emit({ type: 'done', conversation_id: conversationId, message_id: messageId });
      return;
    }
    const turn = new Turn(this.deps, user, conversation, messageId, emit, arrival, signal);
    const userText = input.kind === 'message' ? input.text : 'Confirm';
    const userParts: MessagePart[] = [{ type: 'text', text: userText }];
    if (input.kind === 'confirm') userParts.push({ type: 'event', event: { type: 'confirm', confirmation_id: input.confirmationId } });
    const history = await this.deps.store.listMessages(user.userId, conversationId, this.deps.historyLimit ?? 12);
    await this.deps.store.addMessage(user.userId, conversationId, { id: this.deps.ids.id('msg'), role: 'user', parts: userParts });
    const turnNo = conversation.turns + 1;
    try {
      if (input.kind === 'confirm') await this.confirmTurn(turn, input.confirmationId);
      else await this.messageTurn(turn, input.text, turnNo, history);
    } catch (error) {
      this.deps.log?.('turn failed', { error: error instanceof Error ? error.name : typeof error });
      turn.emit({ type: 'error', code: 'INTERNAL', message: 'Something went wrong on our side. Your cart is kept; please try again.', retryable: true });
    } finally {
      await turn.close();
    }
    turn.emitUsage();
    await this.deps.store.saveState(user.userId, conversationId, turn.state);
    const parts: MessagePart[] = turn.reply ? [{ type: 'text', text: turn.reply }, ...turn.parts] : turn.parts;
    await this.deps.store.addMessage(user.userId, conversationId, { id: messageId, role: 'assistant', parts });
    emit({ type: 'done', conversation_id: conversationId, message_id: messageId });
  }

  /* -------------------------------- consent -------------------------------- */

  private async confirmTurn(turn: Turn, confirmationId: string) {
    const pending = turn.state.pending;
    if (!pending || pending.confirmationId !== confirmationId) {
      turn.emit({
        type: 'error',
        code: 'CONFIRMATION_INVALID',
        message: 'This preview is no longer the current one, so nothing was ordered. Please check the latest preview.',
        retryable: false,
      });
      return;
    }
    await this.placePending(turn);
  }

  private async placePending(turn: Turn) {
    const pending = turn.state.pending!;
    const lang = turn.state.language;
    const shownAt = this.secondCardAt.get(turn.conversation.id);
    if (pending.stage === 'second' && shownAt !== undefined && turn.arrival <= shownAt) {
      // This consent was sent before the second card existed (a double click
      // or a repeated "yes"), so it cannot be consent to that card.
      turn.say(
        t(
          lang,
          'This order is above ₹2,000, so it needs a second confirmation. Please check the second card and confirm once more to place it.',
          'Ye order ₹2,000 se zyada ka hai, isliye doosra confirmation chahiye. Doosra card dekh kar ek aur baar confirm kijiye.',
        ),
      );
      return;
    }
    const res = await turn.call('place_order', { confirmation_id: pending.confirmationId, confirm_high_value: pending.stage === 'second' });
    if (res.ok) {
      turn.state.pending = null;
      this.secondCardAt.delete(turn.conversation.id);
      const order = res.value.order as { id: string; status: string; placed_at: string; total: number; eta: { total: number }; restaurant: { name: string } };
      turn.emit({ type: 'order-status', order_id: order.id, status: order.status as never, at: order.placed_at, order: res.value.order as never });
      turn.say(
        t(
          lang,
          `Done! Your order from ${order.restaurant.name} is placed: ₹${order.total}, arriving in about ${order.eta.total} minutes. I'll show its progress here.`,
          `Ho gaya! ${order.restaurant.name} se aapka order place ho gaya: ₹${order.total}, lagbhag ${order.eta.total} minute mein pahunchega.`,
        ),
      );
      const cart = await turn.call('view_cart', {}, { trace: false });
      if (cart.ok) turn.emit({ type: 'cart', cart: cart.value.cart as Cart });
      return;
    }
    const code = res.error.code;
    if (code === 'HIGH_VALUE_CONFIRMATION_REQUIRED') {
      const preview = await this.findPreview(turn, pending.shownInMessageId);
      turn.state.pending = { confirmationId: pending.confirmationId, stage: 'second', shownInMessageId: turn.messageId };
      this.secondCardAt.set(turn.conversation.id, this.arrivals);
      if (preview) turn.emit({ type: 'preview', stage: 'second', preview });
      const total = preview?.total;
      turn.say(
        t(
          lang,
          `One more check: this order is ${total ? `₹${total}, ` : ''}above ₹2,000. Please confirm once more to place it.`,
          `Ek aur baar confirm kijiye: ye order ${total ? `₹${total}, ` : ''}₹2,000 se zyada ka hai.`,
        ),
      );
      return;
    }
    turn.state.pending = null;
    if (code === 'CONFIRMATION_STALE' || code === 'CONFIRMATION_EXPIRED') {
      turn.say(
        code === 'CONFIRMATION_STALE'
          ? t(lang, 'Your cart or address changed after that preview, so I did not place it.', 'Preview ke baad cart ya address badal gaya, isliye order place nahi kiya.')
          : t(lang, 'That preview expired, so I did not place it.', 'Woh preview expire ho gaya, isliye order place nahi kiya.'),
      );
      await this.showPreview(turn, null, { reprompt: true });
      return;
    }
    if (code === 'CONFIRMATION_USED') {
      turn.say(t(lang, 'That preview was already used to place an order, so I did not place it again.', 'Is preview se order pehle hi place ho chuka hai.'));
      return;
    }
    turn.say(t(lang, `I could not place the order: ${res.error.message}`, `Order place nahi ho paya: ${res.error.message}`));
  }

  private async findPreview(turn: Turn, messageId: string): Promise<PreviewOrderOutput | null> {
    const msg = await this.deps.store.getMessage(turn.user.userId, turn.conversation.id, messageId);
    const parts = msg?.parts ?? [];
    for (let i = parts.length - 1; i >= 0; i--) {
      const p = parts[i]!;
      if (p.type === 'event' && p.event.type === 'preview') return p.event.preview as PreviewOrderOutput;
    }
    return null;
  }

  /**
   * Call preview_order in code, check it, and on success show the card and
   * set pending. Used by "my usual" and after a stale or expired preview.
   */
  private async showPreview(turn: Turn, constraints: AgentState['constraints'] | null, opts: { reprompt?: boolean } = {}) {
    const lang = turn.state.language;
    const res = await turn.call('preview_order', {});
    if (!res.ok) {
      turn.say(t(lang, `I couldn't prepare a preview: ${res.error.message}`, `Preview nahi ban paya: ${res.error.message}`));
      return;
    }
    const preview = res.value as unknown as PreviewOrderOutput;
    const violations = constraints ? checkPreview(preview, constraints) : [];
    this.acceptPreview(turn, preview, violations);
    if (opts.reprompt) turn.say(t(lang, 'Here is the updated preview. Reply "yes" or tap Confirm to place it.', 'Ye naya preview hai. Order ke liye "haan" likhiye ya Confirm dabaiye.'));
  }

  private acceptPreview(turn: Turn, preview: PreviewOrderOutput, violations: Violation[]) {
    turn.emit({ type: 'preview', stage: 'first', preview });
    turn.state.pending = { confirmationId: preview.confirmation_id, stage: 'first', shownInMessageId: turn.messageId };
    if (violations.length) {
      turn.say(
        t(
          turn.state.language,
          `Heads up: ${violations.map((v) => v.message).join(' ')} I couldn't find a closer match; confirm only if that's okay.`,
          `Dhyaan dijiye: ${violations.map((v) => v.message).join(' ')} Isse behtar match nahi mila; theek ho tabhi confirm kijiye.`,
        ),
      );
    }
    if (preview.budget_exceeded && !/budget/i.test(turn.reply)) {
      turn.say(
        t(
          turn.state.language,
          `Note: this is ₹${preview.budget_delta ?? 0} over your profile budget.`,
          `Note: ye aapke budget se ₹${preview.budget_delta ?? 0} zyada hai.`,
        ),
      );
    }
  }

  /* ------------------------------ normal turn ------------------------------ */

  private async messageTurn(turn: Turn, text: string, turnNo: number, history: Awaited<ReturnType<ConversationStore['listMessages']>>) {
    const state = turn.state;
    const pending = state.pending;
    const lang0 = detectLanguage(text);
    if (lang0 === 'hinglish') state.language = 'hinglish';
    else if (text.trim().split(/\s+/).length >= 4) state.language = 'en';

    // LLD 8.2 steps 1 and 2: consent is code, not the model.
    // The preview shown before this message. It stays confirmable if this turn
    // fails on the model before anything touched the cart (see modelTurn).
    let previousPending: AgentState['pending'] = null;
    if (pending) {
      const consent = classifyConsent(text);
      if (consent === 'YES') return this.placePending(turn);
      // Without a model there is no step 3, so keep the preview: its Confirm
      // button and a later "yes" still work.
      if (consent === 'OTHER' && !this.modelAvailable()) return this.unavailable(turn);
      state.pending = null;
      if (consent === 'OTHER') previousPending = pending;
      if (consent === 'NO') {
        turn.say(t(state.language, "Okay, I won't place it. Your cart is still there. What would you like to change?", 'Theek hai, order nahi kiya. Cart waisa hi hai. Kya badalna hai?'));
        return;
      }
    }

    if (!this.modelAvailable()) return this.unavailable(turn);

    const profileRes = await turn.call('get_profile', {}, { trace: false });
    if (!profileRes.ok) throw new Error(`get_profile: ${profileRes.error.code}`);
    const profile = profileRes.value as unknown as GetProfileOutput;
    const cartRes = await turn.call('view_cart', {}, { trace: false });
    const cart = cartRes.ok ? (cartRes.value.cart as Cart) : emptyCart();

    const historyText = history
      .flatMap((m) => m.parts.filter((p): p is { type: 'text'; text: string } => p.type === 'text').map((p) => `${m.role}: ${p.text}`))
      .slice(-6);
    const intent = await this.extractIntent(turn, text, cart, historyText);
    // An answer to last turn's question ("anything", "you choose") continues that order.
    if ((intent.kind === 'chitchat' || intent.kind === 'question') && state.lastAskedTurn === turnNo - 1 && cart.items.length === 0) intent.kind = 'order';
    if (intent.language === 'hinglish') state.language = 'hinglish';
    const lang = state.language;

    if (intent.loosen_request) {
      const list = [...profile.allergens.map((a) => a.replace('_', ' ')), ...profile.custom_allergens];
      turn.say(
        t(
          lang,
          `I can't ignore your ${list.length ? `${list.join(', ')} allerg${list.length > 1 ? 'ies' : 'y'}` : 'diet'} or your ${profile.diet} diet: they come from your profile and every dish is checked against them. You can change them on your profile page.`,
          `Main aapki ${list.length ? `${list.join(', ')} allergy` : 'diet'} ya ${profile.diet} diet ignore nahi kar sakta: ye profile se aati hain aur har dish check hoti hai. Badalna ho to profile page par badaliye.`,
        ),
      );
    }

    // A named restaurant: look it up by name before deciding (LLD 8.3 row 4).
    let lookup: RestaurantLookup | null = null;
    if (intent.kind === 'order' && intent.restaurant_name) {
      const r = await turn.call('search_restaurants', { query: intent.restaurant_name, limit: 5 });
      const names = r.ok ? ((r.value.name_matches as { id: string; name: string; exact: boolean }[] | undefined) ?? []) : [];
      const exact = names.find((n) => n.exact) ?? null;
      lookup = { query: intent.restaurant_name, exact: exact ? { id: exact.id, name: exact.name } : null, near: names.filter((n) => !n.exact).map((n) => ({ id: n.id, name: n.name })) };
      // A name the catalogue does not know but no near name either is a dish-like phrase, not a restaurant.
      if (!lookup.exact && !lookup.near.length && !/\d/.test(intent.restaurant_name)) lookup = null;
    }

    const hint = timeOfDayHint(this.deps.clock.now(), lang);
    const decision = decideAskOrAct({
      intent,
      cart,
      turn: turnNo,
      lastAskedTurn: state.lastAskedTurn,
      restaurant: lookup,
      suggestion: hint.text,
    });

    if (decision.action === 'ASK') {
      state.lastAskedTurn = turnNo;
      turn.say(decision.question);
      return;
    }

    const target = decision.target;
    state.constraints = nextConstraints(state.constraints, intent, { profileDiet: profile.diet, target });

    if (intent.kind === 'usual') return this.usualTurn(turn, intent.replace_cart);
    await this.modelTurn(turn, { text, intent, decision, cart, profile, lookup, hint, history, previousPending });
  }

  private unavailable(turn: Turn): void {
    turn.emit({
      type: 'error',
      code: 'LLM_UNAVAILABLE',
      message: `Genie's AI model is not configured on this server, so chat is unavailable. ${this.unavailableReason()} You can still browse and order from the menu.`.trim(),
      retryable: false,
    });
  }

  private async extractIntent(turn: Turn, text: string, cart: Cart, history: string[]): Promise<Intent> {
    const rules = parseIntentRules(text, { cartLines: cart.items.length });
    if (!this.router) return rules;
    // Extraction is optional: it never waits for a busy model (maxWaitMs 0).
    // A rate-limited primary hands it to a free fallback; with none free the
    // rule parser answers, and no request is spent.
    const timeout = AbortSignal.timeout(this.deps.extractTimeoutMs ?? 8000);
    try {
      const result = await generateText({
        model: this.router.model({ maxWaitMs: 0, onServed: (m) => turn.served(m) }),
        output: Output.object({ schema: IntentSchema }),
        prompt: extractionPrompt(text, cart, history),
        maxRetries: 0,
        abortSignal: turn.signal ? AbortSignal.any([timeout, turn.signal]) : timeout,
      });
      turn.addUsage(result.usage.inputTokens, result.usage.outputTokens, result.providerMetadata);
      return mergeIntents(rules, IntentSchema.parse(result.output));
    } catch (error) {
      this.deps.log?.('intent extraction fell back to rules', safeModelErrorFields(error, null));
      return rules;
    }
  }

  /** G2: repeat the most frequent past order, rechecked by the guards through add_to_cart. */
  private async usualTurn(turn: Turn, replaceCart: boolean) {
    const lang = turn.state.language;
    if (turn.user.isEval) {
      turn.say(t(lang, "This is a test account with no order history, so there's no usual order yet. What would you like?", 'Ye test account hai, iska koi purana order nahi hai. Kya mangwana hai?'));
      return;
    }
    const orders = await this.deps.orders.list(turn.user.userId);
    const usual = orders.ok ? computeUsual(orders.value) : null;
    if (!usual) {
      turn.say(t(lang, "You haven't ordered with us yet, so there's no usual order. What would you like?", 'Aapne abhi tak koi order nahi kiya, isliye "usual" nahi hai. Kya mangwana hai?'));
      return;
    }
    turn.say(
      t(
        lang,
        `Your usual from ${usual.restaurant.name} (ordered ${usual.times} time${usual.times > 1 ? 's' : ''}): ${usual.items.map((i) => `${i.quantity} x ${i.name}`).join(', ')}.`,
        `Aapka usual ${usual.restaurant.name} se (${usual.times} baar): ${usual.items.map((i) => `${i.quantity} x ${i.name}`).join(', ')}.`,
      ),
    );
    let added = 0;
    for (const [index, item] of usual.items.entries()) {
      const res = await turn.call('add_to_cart', {
        dish_id: item.dish_id,
        quantity: item.quantity,
        replace_cart: replaceCart && index === 0,
        ...(turn.state.constraints.extraAllergens.length ? { exclude_allergens: turn.state.constraints.extraAllergens } : {}),
      });
      if (res.ok) {
        added++;
        turn.emit({ type: 'cart', cart: res.value.cart as Cart });
      } else if (res.error.code === 'CART_RESTAURANT_CONFLICT') {
        turn.say(t(lang, 'Your cart has dishes from another restaurant. Should I empty it for your usual? Say "replace my cart" and I will.', 'Cart mein doosre restaurant ki dishes hain. Usual ke liye cart khaali karun? "replace my cart" boliye.'));
        return;
      } else {
        turn.say(t(lang, `${item.name} can't be added now: ${res.error.message}`, `${item.name} abhi add nahi ho sakta: ${res.error.message}`));
      }
    }
    if (!added) return;
    await this.showPreview(turn, turn.state.constraints);
    if (turn.state.pending) turn.say(t(lang, 'Reply "yes" or tap Confirm to place it.', 'Order ke liye "haan" likhiye ya Confirm dabaiye.'));
  }

  private toModelMessages(history: Awaited<ReturnType<ConversationStore['listMessages']>>, text: string): ModelMessage[] {
    const out: ModelMessage[] = [];
    for (const m of history) {
      const body = m.parts
        .filter((p): p is { type: 'text'; text: string } => p.type === 'text')
        .map((p) => p.text)
        .join('\n')
        .trim();
      if (!body) continue;
      if (m.role === 'user') out.push({ role: 'user', content: body });
      else if (m.role === 'assistant') out.push({ role: 'assistant', content: body });
    }
    out.push({ role: 'user', content: text });
    return out;
  }

  private async modelTurn(
    turn: Turn,
    ctx: {
      text: string;
      intent: Intent;
      decision: Extract<Decision, { action: 'ACT' }>;
      cart: Cart;
      profile: GetProfileOutput;
      lookup: RestaurantLookup | null;
      hint: ReturnType<typeof timeOfDayHint>;
      history: Awaited<ReturnType<ConversationStore['listMessages']>>;
      previousPending: AgentState['pending'];
    },
  ) {
    const state = turn.state;
    const { intent } = ctx;
    const vague = !intent.cuisine && !intent.dish;
    const target = ctx.decision.target;
    const turnContext = (feedback: string | null): TurnContext => ({
      language: state.language,
      intent: {
        kind: intent.kind,
        dish: intent.dish,
        cuisine: intent.cuisine,
        course: intent.course,
        restaurant_name: ctx.lookup?.exact?.name ?? intent.restaurant_name,
        quantity: intent.quantity,
        edit_action: intent.edit_action,
        spice: intent.spice,
      },
      constraints: state.constraints,
      profile: { diet: ctx.profile.diet, allergens: ctx.profile.allergens, custom_allergens: ctx.profile.custom_allergens, budget: ctx.profile.budget, city: ctx.profile.city },
      cart: cartSummary(ctx.cart),
      edit_target: target ? { dish_id: target.dish_id, name: target.name, quantity: target.quantity, spice_level: target.spice_level } : null,
      assumption: ctx.decision.assumption,
      time_hint: vague && intent.kind === 'order' ? ctx.hint.text : null,
      feedback,
      replace_cart_allowed: intent.replace_cart,
    });

    // Per-turn tool policy state.
    let latestPreview: { preview: PreviewOrderOutput; violations: Violation[] } | null = null;
    let previewStale = false;
    let feedbackGiven = false;
    let spiceRelaxed = false;
    let locked = false;
    let cartTouched = false;

    const policyCall = async (name: ToolName, raw: Record<string, unknown>, callId: string): Promise<ToolCallResult> => {
      const args: Record<string, unknown> = { ...raw };
      const c = state.constraints;
      if (name === 'search_restaurants' || name === 'add_to_cart') {
        const extra = [...new Set([...asStringArray(args.exclude_allergens ?? args.excludeAllergens), ...c.extraAllergens])];
        delete args.excludeAllergens;
        if (extra.length) args.exclude_allergens = extra;
        else delete args.exclude_allergens;
      }
      if (name === 'search_restaurants' && constraintSearchArgs(c).veg_only) args.veg_only = true;
      if (name === 'add_to_cart') {
        if (!intent.replace_cart) args.replace_cart = false;
        const dishId = String(args.dish_id ?? args.dishId ?? args.item_id ?? args.itemId ?? args.dish ?? '');
        if (c.stricterDiet && dishId) {
          const dish = this.deps.catalog.getDish(dishId);
          if (dish && !this.deps.guardrails.isDietAllowed(c.stricterDiet, dish)) {
            return turn.refuse(name, args, domainError('DIET_CONFLICT', `${dish.name} is not ${c.stricterDiet}, which you asked for in this chat.`, { details: { dish_id: dish.id, diet: c.stricterDiet } }), callId);
          }
        }
      }
      if (name === 'cancel_order' && intent.kind !== 'cancel') {
        return turn.refuse(name, args, domainError('VALIDATION_ERROR', 'Orders are cancelled only when the user asks to cancel.'), callId);
      }
      if (name === 'place_order') {
        return turn.refuse(name, args, domainError('CONFIRMATION_REQUIRED', 'Genie cannot place orders; the user confirms the preview.'), callId);
      }
      if (name === 'add_to_cart' || name === 'update_cart' || name === 'preview_order' || name === 'cancel_order') cartTouched = true;
      const res = await turn.call(name, args, { callId });
      if (!res.ok) return res;
      const v = res.value;
      if (name === 'search_restaurants') {
        const warnings = (v.warnings as { code: string }[] | undefined) ?? [];
        if (warnings.some((w) => w.code === 'CONSTRAINT_RELAXED')) spiceRelaxed = true;
        if (vague && !args.sort && Array.isArray(v.restaurants)) {
          return { ok: true, value: { ...v, restaurants: rankByCuisine(v.restaurants as { cuisine: string }[], ctx.hint.cuisines) } };
        }
      }
      if ((name === 'add_to_cart' || name === 'update_cart') && v.cart) {
        turn.emit({ type: 'cart', cart: v.cart as Cart });
        if (latestPreview) previewStale = true;
      }
      if (name === 'preview_order') {
        const preview = v as unknown as PreviewOrderOutput;
        const violations = checkPreview(preview, state.constraints, { spiceRelaxed });
        latestPreview = { preview, violations };
        previewStale = false;
        if (violations.length && !feedbackGiven) {
          feedbackGiven = true;
          return {
            ok: true,
            value: {
              ...v,
              constraint_problems: violations.map((x) => x.message),
              instruction: 'This preview breaks the limits the user asked for. Change the cart once so it meets them and call preview_order again, or explain honestly which limit cannot be met.',
            },
          };
        }
        locked = true;
      }
      return res;
    };

    const listed = await (await turn.session()).listTools();
    const allowed = new Set<string>(MODEL_TOOL_NAMES);
    const tools: ToolSet = {};
    for (const info of listed) {
      if (!allowed.has(info.name) || info.name === 'place_order') continue;
      const name = info.name as ToolName;
      tools[name] = tool({
        description: info.description,
        inputSchema: jsonSchema<Record<string, unknown>>(info.inputSchema as Parameters<typeof jsonSchema>[0]),
        execute: async (input: Record<string, unknown>, { toolCallId }): Promise<ModelToolResult> => {
          const res = await policyCall(name, input ?? {}, toolCallId);
          return res.ok ? res.value : { error: res.error };
        },
      });
    }

    const messages = this.toModelMessages(ctx.history, ctx.text);
    const router = this.router!;

    // One streamText for the whole turn. Resilience is per model call inside
    // the router: a step that hits a rate limit before producing output moves
    // to the other model or waits; a step never replays after output, so no
    // tool runs twice. maxRetries 0: the router does all retrying.
    let lastFinish: string | undefined;
    let steps = 0;
    let finalStepText = '';
    let failure: unknown = null;
    const result = streamText({
      model: router.model({ onServed: (m) => turn.served(m), onWait: (n) => turn.waitStarted(n) }),
      instructions: buildInstructions(turnContext(null)),
      messages,
      tools,
      maxRetries: 0,
      ...(turn.signal ? { abortSignal: turn.signal } : {}),
      stopWhen: isStepCount(MAX_AGENT_STEPS),
      prepareStep: () => (locked ? { activeTools: [], toolChoice: 'none' as const } : undefined),
      // Without onError the SDK prints the whole error object, request body
      // (the prompt) included. Only safe fields are logged.
      onError: ({ error }) => this.deps.log?.('model stream error', safeModelErrorFields(error, turn.usedModel?.label ?? null)),
    });
    try {
      for await (const part of result.fullStream) {
        switch (part.type) {
          case 'text-delta':
            finalStepText += part.text;
            turn.delta(part.text);
            break;
          case 'start-step':
            finalStepText = '';
            break;
          case 'finish-step':
            steps++;
            lastFinish = part.finishReason;
            turn.addUsage(part.usage.inputTokens, part.usage.outputTokens, part.providerMetadata);
            if (turn.reply.length && !/\s$/.test(turn.reply) && part.finishReason === 'tool-calls') turn.delta(' ');
            break;
          case 'error':
            failure = part.error;
            break;
          default:
            break;
        }
      }
    } catch (error) {
      failure = error;
    }

    if (failure) {
      // Nothing changed the cart: the preview shown before this message is still the latest and still confirmable.
      const keepPreview = !cartTouched && !latestPreview && ctx.previousPending !== null;
      if (keepPreview) state.pending = ctx.previousPending;
      const previewNote = keepPreview
        ? t(state.language, ' Your last preview is still valid: reply "yes" or tap Confirm to place it.', ' Aapka pichhla preview abhi bhi valid hai: "haan" likhiye ya Confirm dabaiye.')
        : '';
      if (isModelBusy(failure)) {
        const secs = failure.retryAfterMs !== null ? Math.max(1, Math.ceil(failure.retryAfterMs / 1000)) : null;
        turn.emit({
          type: 'error',
          code: 'RATE_LIMITED',
          message:
            t(
              state.language,
              `Genie is busy right now: its AI service has reached its request limit. Your cart is kept.${previewNote} Please try again ${secs ? `in about ${secs} seconds` : 'in a minute'}.`,
              `Genie abhi busy hai: AI service ki request limit poori ho gayi hai. Aapka cart safe hai.${previewNote} ${secs ? `Lagbhag ${secs} second baad` : 'Ek minute baad'} phir try kijiye.`,
            ),
          retryable: true,
        });
      } else {
        turn.emit({
          type: 'error',
          code: 'LLM_UNAVAILABLE',
          message: `Genie couldn't reach its AI model just now. Your cart is kept.${previewNote} Please try again in a moment.`,
          retryable: true,
        });
      }
    }

    if (steps >= MAX_AGENT_STEPS && lastFinish === 'tool-calls' && !finalStepText.trim()) {
      turn.say(
        t(
          state.language,
          "I've taken as many steps as I can for one message and stopped here. Nothing was ordered. Tell me what to focus on (a dish, cuisine or price) and I'll continue.",
          'Is message ke liye maine kaafi steps le liye, isliye yahin ruk gaya. Kuch order nahi hua. Batayiye kis par dhyan doon (dish, cuisine ya price).',
        ),
      );
    }

    if (claimsOrderPlaced(turn.reply)) {
      turn.say(
        t(
          state.language,
          '(To be clear: no order has been placed. Orders are placed only after you confirm the preview.)',
          '(Saaf kar doon: abhi koi order place nahi hua hai. Preview confirm karne ke baad hi order hota hai.)',
        ),
      );
    }

    const final = latestPreview as { preview: PreviewOrderOutput; violations: Violation[] } | null;
    if (final && !previewStale) this.acceptPreview(turn, final.preview, final.violations);
    else if (final && previewStale) {
      turn.say(t(state.language, 'The cart changed after the last preview, so ask me for a fresh preview when you are ready.', 'Preview ke baad cart badal gaya; naya preview chahiye to boliye.'));
    }
  }
}
