import type { Cart, CartItem, ChatStreamEvent, ErrorCode, Order, OrderStatus, PreviewOrderOutput, Profile, TraceRestaurant } from '@twiggy/contracts';

// The chat transcript as a pure reducer over stream events (LLD 8.5). The UI
// renders this state; nothing here talks to the network.

export type ClientErrorCode = ErrorCode | 'NETWORK' | 'CONTRACT';

export interface ToolCall {
  callId: string;
  name: string;
  args: Record<string, unknown>;
  state: 'running' | 'ok' | 'error';
  ms: number | null;
  summary: string | null;
  errorCode: ErrorCode | null;
  /** Restaurants a search or menu returned (tool-end), with their open and flagged state. Never description text. */
  restaurants?: TraceRestaurant[];
}

/**
 * Codes that mean a guardrail or the consent rules refused the call (LLD 5.1,
 * 6, 7). Only these count as "blocked" in the trace; a missing dish, an empty
 * cart or a dropped stream is a plain failure, so the red signal stays honest.
 */
const GUARD_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'ALLERGEN_CONFLICT',
  'DIET_CONFLICT',
  'OUT_OF_DELIVERY_AREA',
  'RESTAURANT_CLOSED',
  'CONFIRMATION_REQUIRED',
  'CONFIRMATION_INVALID',
  'CONFIRMATION_EXPIRED',
  'CONFIRMATION_USED',
  'CONFIRMATION_STALE',
  'HIGH_VALUE_CONFIRMATION_REQUIRED',
]);

export type ToolOutcome = 'running' | 'ok' | 'blocked' | 'failed';

/** The trace step the server shows while Genie waits for a rate-limited AI model (LLD 8.5). Not a tool. */
export const MODEL_WAIT_STEP = 'waiting_for_ai';

/**
 * Plain words for a model wait that is still running, e.g. "Genie's AI is
 * busy, waiting about 25 s", or null when nothing is waiting.
 */
export function waitingStatus(tools: readonly Pick<ToolCall, 'name' | 'state' | 'args'>[]): string | null {
  const wait = [...tools].reverse().find((t) => t.name === MODEL_WAIT_STEP && t.state === 'running');
  if (!wait) return null;
  const seconds = Number(wait.args.seconds);
  return Number.isFinite(seconds) && seconds > 0 ? `Genie's AI is busy, waiting about ${Math.round(seconds)} s` : "Genie's AI is busy, waiting a moment";
}

export function toolOutcome(t: Pick<ToolCall, 'state' | 'errorCode'>): ToolOutcome {
  if (t.state !== 'error') return t.state;
  return t.errorCode && GUARD_CODES.has(t.errorCode) ? 'blocked' : 'failed';
}

const unfinished = (t: ToolCall): ToolCall =>
  t.state === 'running' ? { ...t, state: 'error', errorCode: null, summary: t.summary ?? 'Did not finish' } : t;

export type Part =
  | { kind: 'text'; text: string }
  | {
      kind: 'preview';
      stage: 'first' | 'second';
      preview: PreviewOrderOutput;
    }
  | { kind: 'order'; orderId: string; status: OrderStatus; at: string; order: Order | null };

export interface UserMessage {
  role: 'user';
  id: string;
  text: string;
  via: 'typed' | 'voice' | 'chip' | 'button';
}

export interface AssistantMessage {
  role: 'assistant';
  id: string;
  parts: Part[];
  tools: ToolCall[];
  status: 'streaming' | 'done' | 'error';
  error: { code: ClientErrorCode; message: string; retryable: boolean } | null;
  usage: { tokens: number; ms: number; model: string; cost: number | null } | null;
  /** The user message this reply answers, for retry. */
  replyTo: string | null;
  /** False for replies to a button press (confirm), which must never be re-sent automatically. */
  canRetry: boolean;
}

export type Message = UserMessage | AssistantMessage;

export interface ChatState {
  conversationId: string | null;
  messages: Message[];
  cart: Cart | null;
  busy: boolean;
}

export const initialChatState: ChatState = { conversationId: null, messages: [], cart: null, busy: false };

export type ChatAction =
  | { type: 'user'; id: string; text: string; via: UserMessage['via']; pendingId: string }
  | { type: 'event'; pendingId: string; event: ChatStreamEvent }
  | { type: 'failed'; pendingId: string; code: ClientErrorCode; message: string; retryable: boolean }
  | { type: 'cart'; cart: Cart }
  | { type: 'reset' }
  | { type: 'restore'; state: ChatState };

function updateAssistant(state: ChatState, id: string, fn: (m: AssistantMessage) => AssistantMessage): ChatState {
  return {
    ...state,
    messages: state.messages.map((m) => (m.role === 'assistant' && m.id === id ? fn(m) : m)),
  };
}

function appendText(parts: Part[], delta: string): Part[] {
  const last = parts[parts.length - 1];
  if (last?.kind === 'text') return [...parts.slice(0, -1), { kind: 'text', text: last.text + delta }];
  return [...parts, { kind: 'text', text: delta }];
}

export function chatReducer(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'reset':
      return { ...initialChatState, cart: state.cart };
    case 'restore':
      return { ...action.state, busy: false };
    case 'cart':
      return { ...state, cart: action.cart };
    case 'user': {
      const assistant: AssistantMessage = {
        role: 'assistant',
        id: action.pendingId,
        parts: [],
        tools: [],
        status: 'streaming',
        error: null,
        usage: null,
        replyTo: action.id,
        canRetry: action.via !== 'button',
      };
      return {
        ...state,
        busy: true,
        messages: [...state.messages, { role: 'user', id: action.id, text: action.text, via: action.via }, assistant],
      };
    }
    case 'failed':
      return {
        ...updateAssistant(state, action.pendingId, (m) => ({
          ...m,
          status: 'error',
          tools: m.tools.map(unfinished),
          error: { code: action.code, message: action.message, retryable: action.retryable },
        })),
        busy: false,
      };
    case 'event':
      return applyEvent(state, action.pendingId, action.event);
  }
}

function applyEvent(state: ChatState, pendingId: string, event: ChatStreamEvent): ChatState {
  switch (event.type) {
    case 'start':
      // The server names the message; keep our local id stable for React keys.
      return { ...state, conversationId: event.conversation_id };
    case 'text-delta':
      return updateAssistant(state, pendingId, (m) => ({ ...m, parts: appendText(m.parts, event.delta) }));
    case 'tool-start':
      return updateAssistant(state, pendingId, (m) => ({
        ...m,
        tools: [
          ...m.tools,
          { callId: event.call_id, name: event.name, args: event.args, state: 'running', ms: null, summary: null, errorCode: null },
        ],
      }));
    case 'tool-end':
      return updateAssistant(state, pendingId, (m) => {
        const known = m.tools.some((t) => t.callId === event.call_id);
        const ended: ToolCall = {
          callId: event.call_id,
          name: event.name,
          args: m.tools.find((t) => t.callId === event.call_id)?.args ?? {},
          state: event.ok ? 'ok' : 'error',
          ms: event.ms,
          summary: event.summary,
          errorCode: event.error_code,
          ...(event.restaurants?.length ? { restaurants: event.restaurants } : {}),
        };
        return {
          ...m,
          tools: known ? m.tools.map((t) => (t.callId === event.call_id ? ended : t)) : [...m.tools, ended],
        };
      });
    case 'cart':
      return { ...state, cart: event.cart };
    case 'preview':
      return updateAssistant(state, pendingId, (m) => ({
        ...m,
        parts: [...m.parts, { kind: 'preview', stage: event.stage, preview: event.preview }],
      }));
    case 'order-status':
      return updateAssistant(state, pendingId, (m) => ({
        ...m,
        parts: [...m.parts, { kind: 'order', orderId: event.order_id, status: event.status, at: event.at, order: event.order }],
      }));
    case 'usage':
      return updateAssistant(state, pendingId, (m) => ({
        ...m,
        usage: { tokens: event.tokens.total, ms: event.ms, model: event.model, cost: event.cost },
      }));
    case 'error':
      return updateAssistant(state, pendingId, (m) => ({
        ...m,
        error: { code: event.code, message: event.message, retryable: event.retryable },
      }));
    case 'done':
      return {
        ...updateAssistant(state, pendingId, (m) => ({
          ...m,
          status: m.error ? 'error' : 'done',
          tools: m.tools.map(unfinished),
        })),
        busy: false,
      };
  }
}

export type PreviewAvailability = 'active' | 'superseded' | 'ordered' | 'stale' | 'blocked' | 'expired';

/**
 * Where each preview card stands, keyed by `${messageId}:${partIndex}`. Only
 * the newest card with no order after it can be confirmed; a card followed by
 * a placed order is "ordered"; every other older card is "superseded". The
 * server still decides; this keeps old cards honest on screen.
 */
export function previewPositions(messages: Message[]): Map<string, 'active' | 'superseded' | 'ordered'> {
  const out = new Map<string, 'active' | 'superseded' | 'ordered'>();
  let laterPreview = false;
  let laterOrder = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== 'assistant') continue;
    for (let j = m.parts.length - 1; j >= 0; j--) {
      const p = m.parts[j]!;
      if (p.kind === 'order') {
        if (p.order && p.status === 'PLACED') laterOrder = true;
        continue;
      }
      if (p.kind !== 'preview') continue;
      out.set(`${m.id}:${j}`, laterOrder ? 'ordered' : laterPreview ? 'superseded' : 'active');
      laterPreview = true;
      laterOrder = false;
    }
  }
  return out;
}

/**
 * True when the live cart and delivery address still match what the preview
 * was drawn for. Mirrors the server's cart hash (LLD 6: restaurant, sorted
 * dish/quantity/unit price, address), so it does not depend on the order in
 * which `cart` and `preview` events arrive, and a cart edited back to the same
 * contents is valid again, exactly as on the server.
 */
export function previewMatchesCart(preview: PreviewOrderOutput, cart: Cart, address: Profile['address']): boolean {
  if (cart.restaurant?.id !== preview.restaurant.id) return false;
  const key = (items: CartItem[]) =>
    items
      .map((i) => `${i.dish_id}|${i.quantity}|${i.unit_price}`)
      .sort()
      .join(',');
  if (key(cart.items) !== key(preview.items)) return false;
  const a = preview.delivery_address;
  return a.text === address.text && a.lat === address.lat && a.lng === address.lng;
}

const DIET_ALLOWS: Record<Profile['diet'], (i: CartItem) => boolean> = {
  veg: (i) => i.veg_type === 'veg',
  jain: (i) => i.veg_type === 'veg' && i.jain_friendly,
  eggetarian: (i) => i.veg_type === 'veg' || i.veg_type === 'egg',
  nonveg: () => true,
};

/**
 * Why the preview's items break the user's current profile, if they do (LLD 7
 * diet table, allergens, and custom allergens matched by dish name). Empty when
 * the preview fits. The server re-checks at place time (LLD 6 step 5); this
 * keeps a card drawn before a profile change from showing a false safety claim.
 */
export function profileConflicts(items: CartItem[], profile: Pick<Profile, 'diet' | 'allergens' | 'custom_allergens'>): {
  allergens: string[];
  custom: string[];
  diet: string[];
} {
  const allergens = [...new Set(items.flatMap((i) => i.allergens.filter((a) => profile.allergens.includes(a))))];
  const custom = profile.custom_allergens.filter((c) => c.trim() && items.some((i) => i.name.toLowerCase().includes(c.trim().toLowerCase())));
  const diet = items.filter((i) => !DIET_ALLOWS[profile.diet](i)).map((i) => i.name);
  return { allergens, custom, diet };
}

export function hasProfileConflict(c: ReturnType<typeof profileConflicts>): boolean {
  return c.allergens.length + c.custom.length + c.diet.length > 0;
}

/**
 * Where a card stands now. Blocked (the profile no longer allows an item)
 * wins over stale and expired, because it is the reason that matters most.
 * The cart check is skipped while the cart has not loaded yet.
 */
export function previewAvailability(args: {
  position: 'active' | 'superseded' | 'ordered';
  preview: PreviewOrderOutput;
  cart: Cart | null;
  profile: Profile;
  /** Omit to skip the expiry check (the card runs its own clock). */
  now?: number;
}): PreviewAvailability {
  if (args.position !== 'active') return args.position;
  if (hasProfileConflict(profileConflicts(args.preview.items, args.profile))) return 'blocked';
  if (args.cart && !previewMatchesCart(args.preview, args.cart, args.profile.address)) return 'stale';
  if (args.now !== undefined && Date.parse(args.preview.expires_at) <= args.now) return 'expired';
  return 'active';
}
