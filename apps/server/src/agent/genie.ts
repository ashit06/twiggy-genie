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
  type Profile,
  type ToolName,
} from '@twiggy/contracts';
import type { GroupService } from '@twiggy/domain';
import { classifyConsent } from './consent';
import {
  checkPreview,
  constraintSearchArgs,
  emptyCart,
  hasChatSafety,
  isSafetyViolation,
  nextConstraints,
  safetyTightened,
  withChatSafety,
  type Constraints,
  type Violation,
} from './constraints';
import { decideAskOrAct, type Decision, type RestaurantLookup } from './decide';
import { groundModelIntent, nameSupported } from './ground';
import { IntentSchema, asksToSeeOrder, detectLanguage, mergeIntents, normaliseText, parseIntentRules, type Intent } from './intent';
import type { McpConnector, ToolCallResult, ToolSession } from './mcp-client';
import { buildInstructions, cartSummary, extractionPrompt, type TurnContext } from './prompt';
import { safeModelErrorFields } from './llm-errors';
import { computeCost, providerCostOf, type ModelChain, type ResolvedModel } from './providers';
import type { Timers } from './rate-limiter';
import { isModelBusy, ModelRouter, type WaitNotice } from './resilient-model';
import type { Conversation, ConversationStore, MessagePart, StoredMessage, TurnMemo } from './store';

export type { TurnMemo } from './store';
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
//  - Chat exclusions and a stricter chat diet are stored as soon as they are
//    read (before any question or refusal) and every preview is checked
//    against them again in code before it can be confirmed (fail closed).
//  - A restaurant the user named is resolved in code; dishes from another
//    restaurant are refused until the user agrees to switch.
//  - Every tool goes through our own /mcp as the user (HLD D4).

export interface GenieDeps {
  connector: McpConnector;
  auth: Pick<AuthService, 'createInternalToken'>;
  orders: Pick<OrderService, 'list'>;
  catalog: Pick<CatalogService, 'getDish' | 'getRestaurant'>;
  guardrails: Pick<GuardrailService, 'isDietAllowed' | 'blockedReasons'>;
  /** B4 group orders (null with SERVICES=fake): tells the model when the host's cart is shared. */
  groups?: Pick<GroupService, 'view'> | null;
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
  /**
   * Aborts the turn's model calls and any wait (for example when the client
   * disconnects). It never interrupts a tool call in progress (the turn waits
   * for it), and it is ignored by confirm and by a typed "yes": placing an
   * order is never abortable once it starts.
   */
  signal?: AbortSignal;
  /**
   * Arrival number from Genie.takeArrival(), taken when the request reached
   * the route, before any await (see Genie.arrivals). Taken here when absent.
   */
  arrival?: number;
  /** Confirm button only: the card that was clicked. Omitted counts as the first card, never as consent to the second. */
  stage?: 'first' | 'second';
}

type ModelToolResult = Record<string, unknown>;

const PLACED_CLAIM =
  /\b(order (has been|is|was) (placed|confirmed|booked|submitted)|i('ve| have)( just)? (placed|booked|confirmed|submitted) (your|the) order|your order is on (its|the) way|order (placed|booked|submitted|confirmed(?=\s*[!.]|\s*$)))(?!\w)|\border (ho gaya|place ho gaya|kar diya)\b/i;

/** Text a model might write that claims an order exists when none was placed this turn. */
export const claimsOrderPlaced = (text: string) => PLACED_CLAIM.test(text);

/**
 * Give the event loop a few turns, so connections and request bodies that
 * already arrived are read. A turn on PGlite resolves every query through
 * microtasks and can otherwise run to its end without any I/O being read.
 */
export async function yieldToIo(rounds = 4): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise<void>((resolve) => setImmediate(resolve));
}

/**
 * Yield until no new chat request has been numbered for a few event-loop
 * turns (at least `min` turns, at most `max`), so a burst of requests that is
 * already at the server is fully read. Costs well under a millisecond when
 * nothing is arriving.
 */
async function settleArrivals(current: () => number, min = 4, max = 64): Promise<void> {
  let seen = current();
  let quiet = 0;
  for (let i = 0; i < max && (i < min || quiet < 3); i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
    if (current() === seen) quiet++;
    else {
      seen = current();
      quiet = 0;
    }
  }
}

const t = (lang: 'en' | 'hinglish', en: string, hi: string) => (lang === 'hinglish' ? hi : en);

function asStringArray(v: unknown): string[] {
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string');
  if (typeof v === 'string') return v.split(',').map((s) => s.trim()).filter(Boolean);
  return [];
}

const dishIdOf = (args: Record<string, unknown>) => String(args.dish_id ?? args.dishId ?? args.item_id ?? args.itemId ?? args.dish ?? '').trim().toUpperCase();

/** A profile with no rules of its own, so blockedReasons reports only the chat exclusions passed with it. */
const NEUTRAL_PROFILE: Profile = {
  user_id: 'chat',
  diet: 'nonveg',
  allergens: [],
  custom_allergens: [],
  budget: null,
  address: { text: '', city: 'Bengaluru', lat: 0, lng: 0 },
  updated_at: '1970-01-01T00:00:00.000Z',
};

/** Words that say the user is fine with a different restaurant than the one named. */
const SWITCH_RESTAURANT =
  /\b(another|other|different|any)\s+(restaurant|place|one)\b|\banywhere\b|\belsewhere\b|\bkahin bhi\b|\bkisi aur\b|\b(dusre|doosre|koi aur|koi bhi)\s+(restaurant|jagah)\b/;

/** Sent to the model once when it described food but left the user nothing to confirm. */
const FINISH_NOTE =
  'Note from the app, not from the user: you have not called preview_order, so the user has nothing to confirm. If a dish you found fits the request, call add_to_cart (unless it is already in the cart) and then preview_order now. Do not repeat what you already said. If nothing fits, say in one sentence what is missing.';

/** Words of someone looking around rather than ordering. */
const BROWSING = /\b(show|list|browse|compare|options?|menu|suggest\w*|recommend me|dikha\w*|batao|kaun ?sa|what|which)\b/;

/**
 * The model found safe food for a clear order, described it and stopped, so
 * the user has nothing to confirm. True when the turn should go on once.
 * Never when the user was only browsing or Genie asked something.
 */
export function stoppedShort(turn: { kind: Intent['kind']; text: string; foundFood: boolean; hasPreview: boolean; reply: string }): boolean {
  if (turn.hasPreview || !turn.foundFood) return false;
  if (turn.kind !== 'order' && turn.kind !== 'edit') return false;
  if (/[?？]/.test(turn.reply)) return false;
  return !BROWSING.test(normaliseText(turn.text));
}

/** Words that ask for more of a dish already in the cart, so add_to_cart may add to its quantity. */
const WANTS_MORE = /\b(more|another|extra|add|aur|ek aur|double|again|plus|one more)\b/;

/** "Yes", "haan wahi", "that one", or the offered name itself: accepting a suggested near match. */
export function acceptsOffer(text: string, offered: { name: string }): boolean {
  const t0 = normaliseText(text);
  const negated = /\b(no|not|nahi|nahin|mat|don't|dont|but|lekin|else|other|another|dusra|doosra|aur koi|kuch aur)\b/.test(t0);
  if (nameSupported(offered.name, text)) return !negated;
  if (classifyConsent(text) === 'YES') return true;
  return (
    /^(yes|yeah|yep|yup|haan|han|ha|ok|okay|sure|ji|haanji|bilkul|theek|thik|correct|right|sahi|wahi|that one|ye wala|yahi|same)\b/.test(t0) &&
    !negated &&
    t0.split(' ').length <= 6
  );
}

/** The memo of the latest assistant message, if any. */
function lastMemo(history: StoredMessage[]): TurnMemo {
  for (let i = history.length - 1; i >= 0; i--) {
    const m = history[i]!;
    if (m.role !== 'assistant') continue;
    const part = m.parts.find((p) => p.type === 'memo');
    return part && part.type === 'memo' ? part.memo : {};
  }
  return {};
}

/** One running turn: stream, recorded parts, MCP session, usage. */
class Turn {
  readonly parts: MessagePart[] = [];
  reply = '';
  memo: TurnMemo = {};
  private sessionP: Promise<ToolSession> | null = null;
  /** Tool calls still running. The turn never ends (or closes its session) before they settle. */
  private readonly inflight = new Set<Promise<unknown>>();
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

  get aborted(): boolean {
    return this.signal?.aborted === true;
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

  /** Wait for every tool call still running, so no tool is left half done. */
  async settle(): Promise<void> {
    while (this.inflight.size) await Promise.allSettled([...this.inflight]);
  }

  async close(): Promise<void> {
    await this.settle();
    if (!this.sessionP) return;
    try {
      await (await this.sessionP).close();
    } catch {
      /* closing is best effort */
    }
  }

  /** Call a tool through /mcp. `trace: false` keeps housekeeping reads out of the visible trace. */
  async call(name: ToolName, args: Record<string, unknown>, opts: { trace?: boolean; callId?: string } = {}): Promise<ToolCallResult> {
    const run = this.callInner(name, args, opts);
    this.inflight.add(run);
    try {
      return await run;
    } finally {
      this.inflight.delete(run);
      // One event-loop turn after every tool call, so requests that reach the
      // server during a long turn are read and numbered at once (PGlite never
      // yields on its own).
      await yieldToIo(1);
    }
  }

  private async callInner(name: ToolName, args: Record<string, unknown>, opts: { trace?: boolean; callId?: string }): Promise<ToolCallResult> {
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
   * chat route, before any await (auth, database, body), through
   * takeArrival(). When a turn shows the second (high-value) card, the latest
   * arrival number is recorded here. Consent is accepted at stage 'second'
   * only from a request that arrived after that card was sent, so a double
   * click or a repeated "yes" sent before the second card existed can never
   * skip it, even where the database serialises every query (PGlite, attack
   * finding 3). In-memory on purpose: after a restart there are no requests
   * in flight.
   */
  private arrivals = 0;
  private readonly secondCardAt = new Map<string, number>();
  /** Shared by every turn in the process: cooldowns and pacing are per model, not per user. */
  private readonly router: ModelRouter | null;

  constructor(private readonly deps: GenieDeps) {
    const models = [deps.models.primary.ok ? deps.models.primary.value : null, deps.models.fallback].filter((m): m is ResolvedModel => m !== null);
    this.router = models.length ? new ModelRouter(models, { ...deps.resilience, log: deps.log }) : null;
  }

  /** Synchronous: call it the moment a chat or confirm request reaches the route, before any await. */
  takeArrival(): number {
    return ++this.arrivals;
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
    const arrival = opts.arrival ?? this.takeArrival();
    await this.locked(conversationId, () => this.run(user, conversationId, emit, { kind: 'message', text }, arrival, opts.signal));
  }

  /**
   * POST /api/chat/confirm: the Confirm button, same path as a typed yes,
   * bound to the card's id. The abort signal is deliberately not used: once a
   * confirm reaches Genie, placing the order runs to its end even if the
   * client goes away (the order is stored and shows up in the order list).
   */
  async confirm(user: TurnUser, conversationId: string, confirmationId: string, emit: Emit, opts: TurnOptions = {}): Promise<void> {
    const arrival = opts.arrival ?? this.takeArrival();
    await this.locked(conversationId, () => this.run(user, conversationId, emit, { kind: 'confirm', confirmationId, stage: opts.stage ?? 'first' }, arrival, undefined));
  }

  private async run(
    user: TurnUser,
    conversationId: string,
    emit: Emit,
    input: { kind: 'message'; text: string } | { kind: 'confirm'; confirmationId: string; stage: 'first' | 'second' },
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
      if (input.kind === 'confirm') await this.confirmTurn(turn, input.confirmationId, input.stage);
      else await this.messageTurn(turn, input.text, turnNo, history);
    } catch (error) {
      this.deps.log?.('turn failed', { error: error instanceof Error ? error.name : typeof error });
      turn.emit({ type: 'error', code: 'INTERNAL', message: 'Something went wrong on our side. Your cart is kept; please try again.', retryable: true });
    } finally {
      await turn.close();
    }
    turn.emitUsage();
    await this.deps.store.saveState(user.userId, conversationId, turn.state);
    const parts: MessagePart[] = turn.reply ? [{ type: 'text', text: turn.reply }, ...turn.parts] : [...turn.parts];
    if (turn.memo.focus || turn.memo.offered || turn.memo.wanted) parts.push({ type: 'memo', memo: turn.memo });
    await this.deps.store.addMessage(user.userId, conversationId, { id: messageId, role: 'assistant', parts });
    emit({ type: 'done', conversation_id: conversationId, message_id: messageId });
  }

  /* -------------------------------- consent -------------------------------- */

  private async confirmTurn(turn: Turn, confirmationId: string, stage: 'first' | 'second') {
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
    // Both cards carry the same id, so the button also says which card it is
    // on: a click on the first card is never consent to the second, whatever
    // the timing.
    if (pending.stage === 'second' && stage !== 'second') return this.needsSecondConfirm(turn);
    await this.placePending(turn);
  }

  /**
   * Chat exclusions and a stricter chat diet, checked in code against the
   * dishes of a preview: a second barrier after the services (which already
   * received the exclusions at search and add). Fails closed: a dish that
   * cannot be looked up counts as a violation.
   */
  private chatSafetyViolations(items: readonly { dish_id: string; name: string }[], c: Constraints): Violation[] {
    if (!hasChatSafety(c)) return [];
    const out: Violation[] = [];
    for (const item of items) {
      const dish = this.deps.catalog.getDish(item.dish_id);
      const restaurant = dish ? this.deps.catalog.getRestaurant(dish.restaurant_id) : null;
      if (!dish || !restaurant) {
        out.push({ kind: 'allergen', message: `I could not check ${item.name} against what you asked to avoid, so I won't offer it.` });
        continue;
      }
      if (c.extraAllergens.length) {
        const reasons = this.deps.guardrails.blockedReasons(dish, restaurant, NEUTRAL_PROFILE, c.extraAllergens);
        if (reasons.length) {
          out.push({ kind: 'allergen', message: `${dish.name}: ${reasons.join(', ')}, and you said to avoid ${c.extraAllergens.join(', ')} in this chat.` });
        }
      }
      if (c.stricterDiet && !this.deps.guardrails.isDietAllowed(c.stricterDiet, dish)) {
        out.push({ kind: 'diet', message: `${dish.name} is not ${c.stricterDiet}, which you asked for in this chat.` });
      }
    }
    return out;
  }

  private needsSecondConfirm(turn: Turn): void {
    turn.say(
      t(
        turn.state.language,
        'This order is above ₹2,000, so it needs a second confirmation. Please check the second card and confirm once more to place it.',
        'Ye order ₹2,000 se zyada ka hai, isliye doosra confirmation chahiye. Doosra card dekh kar ek aur baar confirm kijiye.',
      ),
    );
  }

  private async placePending(turn: Turn) {
    const pending = turn.state.pending!;
    const lang = turn.state.language;
    const shownAt = this.secondCardAt.get(turn.conversation.id);
    if (pending.stage === 'second' && shownAt !== undefined && turn.arrival <= shownAt) {
      // This consent was sent before the second card existed (a double click
      // or a repeated "yes"), so it cannot be consent to that card.
      return this.needsSecondConfirm(turn);
    }
    // Second barrier: what the user said to avoid in this chat, against the
    // previewed dishes, right before placing (the user may have mentioned an
    // allergy after the preview was shown). Fails closed.
    if (hasChatSafety(turn.state.constraints)) {
      const preview = await this.findPreview(turn, pending.shownInMessageId);
      const problems = preview ? this.chatSafetyViolations(preview.items, turn.state.constraints) : [{ kind: 'allergen' as const, message: 'I could not re-check that preview.' }];
      if (problems.length) {
        turn.state.pending = null;
        turn.say(
          t(
            lang,
            `I did not place it: ${problems.map((v) => v.message).join(' ')} Your cart is kept; tell me what to change.`,
            `Order place nahi kiya: ${problems.map((v) => v.message).join(' ')} Cart waisa hi hai; batayiye kya badlun.`,
          ),
        );
        return;
      }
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
      // Let requests that already reached the server be read (and numbered at
      // the route) before the second card counts as shown. PGlite answers
      // through microtasks, so a whole turn can run without Node reading a
      // single new request; a double click's second request then looked as
      // if it came after the card (attack finding 3).
      await settleArrivals(() => this.arrivals);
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
   * The chat exclusions are always checked; the other limits only when given.
   */
  private async showPreview(turn: Turn, constraints: AgentState['constraints'] | null, opts: { reprompt?: boolean } = {}) {
    const lang = turn.state.language;
    const res = await turn.call('preview_order', {});
    if (!res.ok) {
      turn.say(t(lang, `I couldn't prepare a preview: ${res.error.message}`, `Preview nahi ban paya: ${res.error.message}`));
      return;
    }
    const preview = res.value as unknown as PreviewOrderOutput;
    const violations = [...this.chatSafetyViolations(preview.items, turn.state.constraints), ...(constraints ? checkPreview(preview, constraints) : [])];
    if (!this.acceptPreview(turn, preview, violations)) return;
    if (opts.reprompt) turn.say(t(lang, 'Here is the updated preview. Reply "yes" or tap Confirm to place it.', 'Ye naya preview hai. Order ke liye "haan" likhiye ya Confirm dabaiye.'));
  }

  /** Show the card and set pending, unless a safety violation forbids it. Returns whether the preview can be confirmed. */
  private acceptPreview(turn: Turn, preview: PreviewOrderOutput, violations: Violation[]): boolean {
    const safety = violations.filter(isSafetyViolation);
    if (safety.length) {
      turn.say(
        t(
          turn.state.language,
          `I can't offer this order: ${safety.map((v) => v.message).join(' ')} Nothing was ordered; tell me what to change and I'll find something safe.`,
          `Ye order nahi de sakta: ${safety.map((v) => v.message).join(' ')} Kuch order nahi hua; batayiye kya badlun, main kuch safe dhoondhta hoon.`,
        ),
      );
      return false;
    }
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
    return true;
  }

  /* ------------------------------ normal turn ------------------------------ */

  private async messageTurn(turn: Turn, text: string, turnNo: number, history: StoredMessage[]) {
    const state = turn.state;
    const pending = state.pending;
    const lang0 = detectLanguage(text);
    if (lang0 === 'hinglish') state.language = 'hinglish';
    else if (text.trim().split(/\s+/).length >= 4) state.language = 'en';

    // An allergy said in chat is stored before anything else can end the turn
    // (consent, a question, a refusal, the model being down). Allergens only
    // here: the stricter diet needs the profile, read below.
    const constraintsBefore = state.constraints;
    state.constraints = withChatSafety(state.constraints, parseIntentRules(text), null);

    // LLD 8.2 steps 1 and 2: consent is code, not the model.
    // The preview shown before this message. It stays confirmable if this turn
    // fails on the model or only asks a question, as long as nothing touched
    // the cart (see modelTurn).
    let previousPending: AgentState['pending'] = null;
    if (pending) {
      const consent = classifyConsent(text);
      if (consent === 'YES') return this.placePending(turn);
      // "Show me the order again": show the same card again, no model needed.
      if (consent === 'OTHER' && asksToSeeOrder(normaliseText(text))) {
        const preview = await this.findPreview(turn, pending.shownInMessageId);
        // The same message may add an allergy ("I'm allergic to dairy, show me
        // the preview"): never redraw a card it rules out.
        const problems = preview ? this.chatSafetyViolations(preview.items, state.constraints) : [];
        if (preview && problems.length) {
          state.pending = null;
          this.acceptPreview(turn, preview, problems);
          return;
        }
        if (preview) {
          turn.emit({ type: 'preview', stage: pending.stage, preview });
          state.pending = { ...pending, shownInMessageId: turn.messageId };
          turn.say(
            t(
              state.language,
              'Here is your order again. Reply "yes" or tap Confirm to place it, or tell me what to change.',
              'Ye raha aapka order. Order ke liye "haan" likhiye ya Confirm dabaiye, ya batayiye kya badlun.',
            ),
          );
          return;
        }
      }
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
    // Everything the model and the rules read as an exclusion or stricter
    // diet, stored now, before any question or early return.
    state.constraints = withChatSafety(state.constraints, intent, profile.diet);
    const answering = state.lastAskedTurn === turnNo - 1;
    // An answer to last turn's question ("anything", "you choose") continues that order.
    if ((intent.kind === 'chitchat' || intent.kind === 'question') && answering && cart.items.length === 0) intent.kind = 'order';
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
    const memo = lastMemo(history);
    if (intent.kind === 'order' && intent.restaurant_name) {
      const r = await turn.call('search_restaurants', { query: intent.restaurant_name, limit: 5 });
      const names = r.ok ? ((r.value.name_matches as { id: string; name: string; exact: boolean }[] | undefined) ?? []) : [];
      const exact = names.find((n) => n.exact) ?? null;
      lookup = { query: intent.restaurant_name, exact: exact ? { id: exact.id, name: exact.name } : null, near: names.filter((n) => !n.exact).map((n) => ({ id: n.id, name: n.name })) };
      // A name the catalogue does not know but no near name either is a dish-like phrase, not a restaurant.
      if (!lookup.exact && !lookup.near.length && !/\d/.test(intent.restaurant_name)) lookup = null;
    } else if (!intent.restaurant_name && answering && memo.offered && acceptsOffer(text, memo.offered)) {
      // The user accepts the near match offered last turn: exactly that restaurant.
      lookup = { query: memo.offered.name, exact: memo.offered, near: [] };
      intent.restaurant_name = memo.offered.name;
      if (intent.kind !== 'edit') intent.kind = 'order';
      // "Masala dosa from Spice House 7" -> "yes": still masala dosa, now from the offered restaurant.
      if (memo.wanted && !intent.dish && !intent.cuisine && !intent.course) {
        intent.dish = memo.wanted.dish;
        intent.cuisine = memo.wanted.cuisine;
        intent.course = memo.wanted.course as Intent['course'];
      }
    } else if (
      !intent.restaurant_name &&
      answering &&
      memo.focus &&
      (intent.kind === 'order' || intent.kind === 'edit') &&
      !SWITCH_RESTAURANT.test(normaliseText(text)) &&
      classifyConsent(text) !== 'NO'
    ) {
      // Answering a question about the restaurant they named: still that restaurant.
      lookup = { query: memo.focus.name, exact: memo.focus, near: [] };
      intent.restaurant_name = memo.focus.name;
    }
    if (lookup?.exact) turn.memo.focus = lookup.exact;
    else if (lookup && lookup.near[0]) {
      turn.memo.offered = lookup.near[0];
      if (intent.dish || intent.cuisine || intent.course) turn.memo.wanted = { dish: intent.dish, cuisine: intent.cuisine, course: intent.course };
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
    // The client went away while the message was read: no model call for nobody.
    if (turn.aborted) return;
    await this.modelTurn(turn, {
      text,
      intent,
      decision,
      cart,
      profile,
      lookup,
      hint,
      history,
      previousPending,
      turnNo,
      safetyTightened: safetyTightened(constraintsBefore, state.constraints),
    });
  }

  private unavailable(turn: Turn): void {
    turn.emit({
      type: 'error',
      code: 'LLM_UNAVAILABLE',
      message: `Genie's AI model is not configured on this server, so chat is unavailable. ${this.unavailableReason()} You can still browse and order from the menu.`.trim(),
      retryable: false,
    });
  }

  /**
   * Rules always; the model's structured reading when a model is free. The
   * model's dish, cuisine, course, spice, limits and restaurant name count
   * only where the user's own words support them (ground.ts), and words in a
   * named restaurant's name never become food.
   */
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
      const model = groundModelIntent(IntentSchema.parse(result.output), text, rules.restaurant_name);
      // The model found a restaurant name the rules missed (lower case, say):
      // read the food again without that name.
      const ruled = !rules.restaurant_name && model.restaurant_name ? parseIntentRules(text, { cartLines: cart.items.length, restaurantName: model.restaurant_name }) : rules;
      return mergeIntents(ruled, model);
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

  private toModelMessages(history: StoredMessage[], text: string): ModelMessage[] {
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

  /** B4: the user hosts an open group, so the cart is shared and the merged profile applies. Never names anyone. */
  private async groupContext(turn: Turn): Promise<TurnContext['group']> {
    if (!this.deps.groups || turn.user.isEval) return null;
    try {
      const res = await this.deps.groups.view(turn.user.userId);
      const group = res.ok ? res.value.group : null;
      if (!group || group.role !== 'host') return null;
      return { shared_cart: true, members: group.members.length };
    } catch {
      // Unknown group state: say nothing to the model. Safety does not depend
      // on it: the services apply the merged profile at search, add, preview and place.
      return null;
    }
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
      history: StoredMessage[];
      previousPending: AgentState['pending'];
      turnNo: number;
      /** This message added a chat exclusion or a stricter chat diet. */
      safetyTightened: boolean;
    },
  ) {
    const state = turn.state;
    const { intent } = ctx;
    const vague = !intent.cuisine && !intent.dish;
    const target = ctx.decision.target;
    const focus = ctx.lookup?.exact ?? null;
    const group = await this.groupContext(turn);
    const turnContext = (feedback: string | null): TurnContext => ({
      language: state.language,
      intent: {
        kind: intent.kind,
        dish: intent.dish,
        cuisine: intent.cuisine,
        course: intent.course,
        restaurant_name: focus?.name ?? intent.restaurant_name,
        quantity: intent.quantity,
        edit_action: intent.edit_action,
        spice: intent.spice,
      },
      constraints: state.constraints,
      profile: { diet: ctx.profile.diet, allergens: ctx.profile.allergens, custom_allergens: ctx.profile.custom_allergens, budget: ctx.profile.budget, city: ctx.profile.city },
      cart: cartSummary(ctx.cart),
      edit_target: target ? { dish_id: target.dish_id, name: target.name, quantity: target.quantity, spice_level: target.spice_level } : null,
      assumption: ctx.decision.assumption,
      time_hint: vague && intent.kind === 'order' && !focus ? ctx.hint.text : null,
      feedback,
      replace_cart_allowed: intent.replace_cart,
      restaurant: focus,
      group,
    });

    // Per-turn tool policy state.
    let latestPreview: { preview: PreviewOrderOutput; violations: Violation[] } | null = null;
    let previewStale = false;
    let feedbackGiven = false;
    let spiceRelaxed = false;
    let locked = false;
    let cartTouched = false;
    let currentCart: Cart = ctx.cart;
    /** A tool showed at least one safe dish that can be ordered as asked (alternatives do not count). */
    let foundFood = false;
    const userWantsMore = intent.kind === 'edit' || WANTS_MORE.test(normaliseText(ctx.text));

    const policyCall = async (name: ToolName, raw: Record<string, unknown>, callId: string): Promise<ToolCallResult> => {
      let callName: ToolName = name;
      let args: Record<string, unknown> = { ...raw };
      let note: string | null = null;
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
        const dishId = dishIdOf(args);
        const dish = dishId ? this.deps.catalog.getDish(dishId) : null;
        if (c.stricterDiet && dish && !this.deps.guardrails.isDietAllowed(c.stricterDiet, dish)) {
          return turn.refuse(name, args, domainError('DIET_CONFLICT', `${dish.name} is not ${c.stricterDiet}, which you asked for in this chat.`, { details: { dish_id: dish.id, diet: c.stricterDiet } }), callId);
        }
        // The user named a restaurant: a dish from another one is refused until they agree to switch.
        if (focus && dish && dish.restaurant_id !== focus.id) {
          return turn.refuse(
            name,
            args,
            domainError('VALIDATION_ERROR', `The user asked for ${focus.name}; ${dish.name} is from another restaurant. Choose from get_menu with restaurant_id "${focus.id}", or ask the user before switching restaurants.`, {
              details: { restaurant_id: focus.id, dish_restaurant_id: dish.restaurant_id },
            }),
            callId,
          );
        }
        // A repeated request for a dish already in the cart must not silently
        // double it: without "more/another/add/aur", the quantity is set, not added.
        const line = dishId ? currentCart.items.find((i) => i.dish_id === dishId) : undefined;
        if (line && !userWantsMore) {
          const requested = Number(args.quantity ?? args.qty ?? 1);
          const quantity = Number.isInteger(requested) && requested > line.quantity ? requested : line.quantity;
          callName = 'update_cart';
          args = { dish_id: line.dish_id, quantity };
          note = `${line.name} was already in the cart (x${line.quantity}), so nothing was added twice; the quantity is now ${quantity}. Tell the user, then call preview_order if the cart matches the request.`;
        }
      }
      if (name === 'cancel_order' && intent.kind !== 'cancel') {
        return turn.refuse(name, args, domainError('VALIDATION_ERROR', 'Orders are cancelled only when the user asks to cancel.'), callId);
      }
      if (name === 'place_order') {
        return turn.refuse(name, args, domainError('CONFIRMATION_REQUIRED', 'Genie cannot place orders; the user confirms the preview.'), callId);
      }
      if (callName === 'add_to_cart' || callName === 'update_cart' || callName === 'preview_order' || callName === 'cancel_order') cartTouched = true;
      const res = await turn.call(callName, args, { callId });
      if (!res.ok) return res;
      const v = res.value;
      if (name === 'get_menu' && Array.isArray(v.dishes) && (v.dishes as { orderable?: boolean }[]).some((d) => d.orderable)) foundFood = true;
      if (name === 'search_restaurants') {
        if (Array.isArray(v.restaurants) && (v.restaurants as { is_alternative?: boolean }[]).some((x) => !x.is_alternative)) foundFood = true;
        const warnings = (v.warnings as { code: string }[] | undefined) ?? [];
        if (warnings.some((w) => w.code === 'CONSTRAINT_RELAXED')) spiceRelaxed = true;
        if (vague && !args.sort && Array.isArray(v.restaurants)) {
          return { ok: true, value: { ...v, restaurants: rankByCuisine(v.restaurants as { cuisine: string }[], ctx.hint.cuisines) } };
        }
      }
      if ((callName === 'add_to_cart' || callName === 'update_cart') && v.cart) {
        currentCart = v.cart as Cart;
        turn.emit({ type: 'cart', cart: v.cart as Cart });
        foundFood = foundFood || currentCart.items.length > 0;
        if (latestPreview) previewStale = true;
      }
      if (name === 'preview_order') {
        const preview = v as unknown as PreviewOrderOutput;
        const safety = this.chatSafetyViolations(preview.items, state.constraints);
        const violations = [...safety, ...checkPreview(preview, state.constraints, { spiceRelaxed })];
        latestPreview = { preview, violations };
        previewStale = false;
        if (safety.length) {
          // Never confirmable; the model may fix the cart and preview again.
          return {
            ok: false,
            error: domainError('ALLERGEN_CONFLICT', `This cart has something the user said to avoid in this chat: ${safety.map((x) => x.message).join(' ')} Remove it with update_cart (quantity 0) and choose a safe dish, then call preview_order again.`),
          };
        }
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
      return note ? { ok: true, value: { ...v, note } } : res;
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
    let failure: unknown;
    let conversation: ModelMessage[] = messages;
    const previewReady = () => latestPreview !== null && !previewStale;
    // One router model for the whole turn, so its wait budget covers every
    // pass. With the preview ready only a closing sentence is missing, and
    // code can write that: never make the user wait for it.
    const model = router.model({
      onServed: (m) => turn.served(m),
      onWait: (n) => turn.waitStarted(n),
      maxWaitMs: () => (previewReady() ? 0 : undefined),
    });
    let nudged = false;
    let recovered = false;
    /** Exactly what the current step was sent, tool results included. */
    let stepInput: ModelMessage[] = messages;
    let stepCalledTool = false;
    for (;;) {
      failure = null;
      const result = streamText({
        model,
        instructions: buildInstructions(turnContext(null)),
        messages: conversation,
        tools,
        maxRetries: 0,
        ...(turn.signal ? { abortSignal: turn.signal } : {}),
        stopWhen: isStepCount(MAX_AGENT_STEPS - steps),
        prepareStep: ({ messages: input }) => {
          stepInput = input;
          return locked ? { activeTools: [], toolChoice: 'none' as const } : undefined;
        },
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
              stepCalledTool = false;
              break;
            case 'tool-call':
              stepCalledTool = true;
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
      if (turn.aborted || steps >= MAX_AGENT_STEPS) break;
      if (failure) {
        // The model broke off in the middle of a sentence. Resume once from
        // that step's own input: every finished tool result is in it, and a
        // step that called a tool is never repeated, so no tool runs twice.
        if (recovered || previewReady() || stepCalledTool || !finalStepText || isModelBusy(failure)) break;
        recovered = true;
        this.deps.log?.('model broke off mid-reply; resuming once', { steps });
        conversation = stepInput;
        turn.delta('\n\n');
        continue;
      }
      if (nudged || !stoppedShort({ kind: intent.kind, text: ctx.text, foundFood, hasPreview: previewReady(), reply: turn.reply })) break;
      nudged = true;
      // One more pass, same turn and step budget. It only asks the model to
      // finish: every tool still goes through policyCall, and the user confirms.
      this.deps.log?.('model stopped before a preview; continuing once', { steps });
      conversation = [...conversation, ...(await result.responseMessages), { role: 'user', content: FINISH_NOTE }];
      if (turn.reply && !/\s$/.test(turn.reply)) turn.delta(' ');
    }
    // A tool the model started may still be running when the stream ends
    // (an abort does not wait for it). Let it finish before deciding anything.
    await turn.settle();

    if (turn.aborted) {
      // The client went away mid-turn. Whatever the tools did is kept (the
      // cart is real), but a preview the user never saw is never made
      // confirmable: no pending is set, so a later "yes" cannot place it.
      this.deps.log?.('turn aborted by the client', { steps });
      return;
    }

    if (failure && previewReady()) {
      // Only the closing sentence was lost: the preview is checked, stored
      // and about to be shown, so this is not an error for the user.
      this.deps.log?.('model failed after the preview was ready', safeModelErrorFields(failure, null));
      failure = null;
      turn.say(t(state.language, 'Your order is ready to check in the preview. Reply "yes" or tap Confirm to place it.', 'Aapka order preview mein taiyaar hai. Order ke liye "haan" likhiye ya Confirm dabaiye.'));
    }

    if (failure) {
      // Nothing changed the cart: the preview shown before this message is still the latest and still confirmable.
      const keepPreview = !cartTouched && !latestPreview && ctx.previousPending !== null && !ctx.safetyTightened;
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

    if (failure) return;
    if (!final && !cartTouched) {
      // A question or chat that changed nothing: the preview shown before it
      // is still the latest one for this cart, so keep it confirmable rather
      // than killing it. Only when the message asked for no change (a
      // question, chitchat, tracking), added no new exclusion, and Genie's
      // reply asked nothing back; an order or edit request that the model did
      // not carry out does not revive it, because a "yes" after that could
      // mean yes to something else. The server still re-checks the cart hash,
      // profile and expiry at place time (LLD 6), and placePending re-checks
      // the chat exclusions.
      const harmless = intent.kind === 'question' || intent.kind === 'chitchat' || intent.kind === 'track';
      // Not when Genie asked something back: a "yes" would then be ambiguous.
      const askedBack = /[?？]/.test(turn.reply);
      if (ctx.previousPending && harmless && !ctx.safetyTightened && !askedBack) {
        state.pending = ctx.previousPending;
        turn.say(
          t(
            state.language,
            'Your preview above is unchanged: reply "yes" or tap Confirm to place it.',
            'Upar wala preview waisa hi hai: order ke liye "haan" likhiye ya Confirm dabaiye.',
          ),
        );
      } else if (askedBack) {
        // Genie asked the user something (not always in its last sentence)
        // and acted on nothing: the next
        // answer acts on a stated assumption rather than asking again.
        state.lastAskedTurn = ctx.turnNo;
      }
    } else if (!final && /[?？]/.test(turn.reply)) {
      // The same after a cart change with no preview: "Removed it. Shall I
      // add the mild one?" and then "you pick, go ahead" is an answer.
      state.lastAskedTurn = ctx.turnNo;
    }
  }
}
