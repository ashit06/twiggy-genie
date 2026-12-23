import type { Cart, ChatStreamEvent, ErrorCode, Order, OrderStatus, PreviewOrderOutput } from '@twiggy/contracts';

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
}

export type Part =
  | { kind: 'text'; text: string }
  | {
      kind: 'preview';
      stage: 'first' | 'second';
      preview: PreviewOrderOutput;
      /** Cart version when the card arrived; a later cart change makes the card stale. */
      cartVersion: number | null;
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
          tools: m.tools.map((t) => (t.state === 'running' ? { ...t, state: 'error' } : t)),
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
        parts: [...m.parts, { kind: 'preview', stage: event.stage, preview: event.preview, cartVersion: state.cart?.version ?? null }],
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
          tools: m.tools.map((t) => (t.state === 'running' ? { ...t, state: 'error' } : t)),
        })),
        busy: false,
      };
  }
}

export type PreviewAvailability = 'active' | 'superseded' | 'ordered' | 'stale' | 'expired';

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

export function previewAvailability(args: {
  position: 'active' | 'superseded' | 'ordered';
  cardCartVersion: number | null;
  currentCartVersion: number | null;
  expiresAt: string;
  /** Omit to skip the expiry check (the card runs its own clock). */
  now?: number;
}): PreviewAvailability {
  if (args.position !== 'active') return args.position;
  if (args.cardCartVersion !== null && args.currentCartVersion !== null && args.currentCartVersion !== args.cardCartVersion) {
    return 'stale';
  }
  if (args.now !== undefined && Date.parse(args.expiresAt) <= args.now) return 'expired';
  return 'active';
}
