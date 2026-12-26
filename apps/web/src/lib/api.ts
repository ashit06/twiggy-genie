import {
  AuthResponseSchema,
  CartResponseSchema,
  ChatStreamEventSchema,
  CreateTokenResponseSchema,
  ErrorBodySchema,
  GroupInviteResponseSchema,
  GroupLinkResponseSchema,
  GroupResponseSchema,
  MenuResponseSchema,
  OrderDetailResponseSchema,
  OrdersListResponseSchema,
  PatchCartItemsResponseSchema,
  ProfileResponseSchema,
  TokenListResponseSchema,
  type AuthResponse,
  type CartResponse,
  type ChatConfirmRequest,
  type ChatRequest,
  type ChatStreamEvent,
  type CreateTokenResponse,
  type ErrorCode,
  type LoginRequest,
  type OrderDetailResponse,
  type OrdersListResponse,
  type ProfileResponse,
  type ProfileUpdate,
  type TokenListResponse,
  type CartMutationOutput,
  type GetMenuOutput,
  type GroupInviteResponse,
  type GroupLinkResponse,
  type GroupResponse,
} from '@twiggy/contracts';
import type { Parser } from './schema';
import { NdjsonSplitter, readText, SseParser } from './streams';

// Typed client for the REST and streaming contracts (LLD 4, 8.5). Every
// response is parsed with its contract schema, so a server that drifts from
// the contract shows up as a clear error instead of a broken screen.

export type ClientErrorCode = ErrorCode | 'NETWORK' | 'CONTRACT';

export class ApiError extends Error {
  constructor(
    readonly code: ClientErrorCode,
    message: string,
    readonly status: number,
    readonly nextStep: string | null = null,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Signup body as the form sends it (raw strings; the server normalises aliases). */
export interface SignupBody {
  email: string;
  password: string;
  diet: string;
  allergens?: string[];
  city?: string;
  budget?: number | null;
  address_text?: string;
}

function contractError(path: string, message: string): ApiError {
  console.error(`Response from ${path} does not match the contract: ${message}`);
  return new ApiError('CONTRACT', 'The server sent something unexpected. Please try again.', 0);
}

async function send(method: string, path: string, body?: unknown, signal?: AbortSignal, accept = 'application/json'): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      headers: { Accept: accept, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiError('NETWORK', 'Could not reach Twiggy. Check your connection and try again.', 0);
  }
  if (!res.ok) throw await errorFrom(res);
  return res;
}

async function errorFrom(res: Response): Promise<ApiError> {
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    // Not JSON; fall through to a generic error.
  }
  const parsed = ErrorBodySchema.safeParse(json);
  if (parsed.success) {
    const e = parsed.data.error;
    return new ApiError(e.code, e.message, res.status, e.next_step, e.details);
  }
  return new ApiError(res.status === 401 ? 'UNAUTHORIZED' : 'INTERNAL', `Request failed (${res.status}).`, res.status);
}

async function json<T>(method: string, path: string, schema: Parser<T>, body?: unknown): Promise<T> {
  const res = await send(method, path, body);
  let value: unknown;
  try {
    value = await res.json();
  } catch {
    throw contractError(path, 'body is not JSON');
  }
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw contractError(path, parsed.error.message);
  return parsed.data;
}

async function noContent(method: string, path: string, body?: unknown): Promise<void> {
  await send(method, path, body);
}

export const api = {
  signup: (body: SignupBody): Promise<AuthResponse> => json('POST', '/api/auth/signup', AuthResponseSchema, body),
  login: (body: LoginRequest): Promise<AuthResponse> => json('POST', '/api/auth/login', AuthResponseSchema, body),
  logout: (): Promise<void> => noContent('POST', '/api/auth/logout', {}),
  getProfile: (): Promise<ProfileResponse> => json('GET', '/api/profile', ProfileResponseSchema),
  updateProfile: (body: ProfileUpdate): Promise<ProfileResponse> => json('PUT', '/api/profile', ProfileResponseSchema, body),
  listTokens: (): Promise<TokenListResponse> => json('GET', '/api/tokens', TokenListResponseSchema),
  createToken: (label: string, expiresInMinutes: number | null): Promise<CreateTokenResponse> =>
    json('POST', '/api/tokens', CreateTokenResponseSchema, { label, expires_in_minutes: expiresInMinutes }),
  revokeToken: (id: string): Promise<void> => noContent('DELETE', `/api/tokens/${encodeURIComponent(id)}`),
  getCart: (): Promise<CartResponse> => json('GET', '/api/cart', CartResponseSchema),
  setCartQuantity: (dishId: string, quantity: number): Promise<CartMutationOutput> =>
    json('PATCH', '/api/cart/items', PatchCartItemsResponseSchema, { dish_id: dishId, quantity }),
  listOrders: (): Promise<OrdersListResponse> => json('GET', '/api/orders', OrdersListResponseSchema),
  getOrder: (id: string): Promise<OrderDetailResponse> =>
    json('GET', `/api/orders/${encodeURIComponent(id)}`, OrderDetailResponseSchema),
  chat: (body: ChatRequest, signal?: AbortSignal) => chatStream('/api/chat', body, signal),
  confirm: (body: ChatConfirmRequest, signal?: AbortSignal) => chatStream('/api/chat/confirm', body, signal),
  watchOrder,
  // B4 group orders (LLD 11).
  getGroup: (): Promise<GroupResponse> => json('GET', '/api/group', GroupResponseSchema),
  createGroup: (): Promise<GroupLinkResponse> => json('POST', '/api/group', GroupLinkResponseSchema, {}),
  newGroupLink: (): Promise<GroupLinkResponse> => json('POST', '/api/group/link', GroupLinkResponseSchema, {}),
  groupInvite: (code: string): Promise<GroupInviteResponse> =>
    json('GET', `/api/group/invite/${encodeURIComponent(code)}`, GroupInviteResponseSchema),
  joinGroup: (code: string, displayName?: string): Promise<GroupResponse> =>
    json('POST', '/api/group/join', GroupResponseSchema, displayName ? { code, display_name: displayName } : { code }),
  groupMenu: (): Promise<GetMenuOutput> => json('GET', '/api/group/menu', MenuResponseSchema),
  setGroupShare: (dishId: string, quantity: number): Promise<GroupResponse> =>
    json('PATCH', '/api/group/items', GroupResponseSchema, { dish_id: dishId, quantity }),
  removeGroupLine: (dishId: string): Promise<GroupResponse> =>
    json('DELETE', `/api/group/items/${encodeURIComponent(dishId)}`, GroupResponseSchema),
  removeGroupMember: (memberId: string): Promise<GroupResponse> =>
    json('DELETE', `/api/group/members/${encodeURIComponent(memberId)}`, GroupResponseSchema),
  leaveGroup: (): Promise<GroupResponse> => json('POST', '/api/group/leave', GroupResponseSchema, {}),
  closeGroup: (): Promise<GroupResponse> => json('POST', '/api/group/close', GroupResponseSchema, {}),
};

/**
 * POST a chat request and yield each NDJSON event, validated. An event that
 * fails the contract is skipped (and logged), so one odd line cannot kill a
 * reply. A stream that ends without `done` yields a synthetic retryable error.
 */
async function* chatStream(path: string, body: unknown, signal?: AbortSignal): AsyncGenerator<ChatStreamEvent> {
  const res = await send('POST', path, body, signal, 'application/x-ndjson');
  if (!res.body) throw contractError(path, 'no response body');
  const splitter = new NdjsonSplitter();
  let sawDone = false;
  const handle = function* (lines: string[]): Generator<ChatStreamEvent> {
    for (const line of lines) {
      let raw: unknown;
      try {
        raw = JSON.parse(line);
      } catch {
        console.error('Chat stream line is not JSON; skipped.');
        continue;
      }
      const parsed = ChatStreamEventSchema.safeParse(raw);
      if (!parsed.success) {
        console.error(`Chat stream event does not match the contract; skipped. ${parsed.error.message}`);
        continue;
      }
      if (parsed.data.type === 'done') sawDone = true;
      yield parsed.data;
    }
  };
  try {
    for await (const chunk of readText(res.body, signal)) yield* handle(splitter.push(chunk));
    yield* handle(splitter.flush());
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new ApiError('NETWORK', 'The connection dropped while Genie was replying.', 0);
  }
  if (!sawDone) throw new ApiError('NETWORK', 'The reply was cut off before it finished.', 0);
}

export interface WatchHandlers {
  onUpdate: (detail: OrderDetailResponse) => void;
  onConnection?: (state: 'live' | 'reconnecting' | 'polling') => void;
}

const FINAL_STATUSES = new Set(['DELIVERED', 'CANCELLED']);

/**
 * Follow an order over SSE (GET /api/orders/:id/events), read with fetch so
 * cookies and the dev mock both work. Reconnects with backoff, and falls back
 * to polling GET /api/orders/:id after repeated failures. Stops at a final
 * status or when the signal aborts.
 */
export async function watchOrder(orderId: string, handlers: WatchHandlers, signal: AbortSignal): Promise<void> {
  const path = `/api/orders/${encodeURIComponent(orderId)}/events`;
  let failures = 0;
  let finished = false;
  const deliver = (detail: OrderDetailResponse) => {
    handlers.onUpdate(detail);
    if (FINAL_STATUSES.has(detail.status)) finished = true;
  };
  while (!signal.aborted && !finished) {
    if (failures < 3) {
      try {
        const res = await send('GET', path, undefined, signal, 'text/event-stream');
        if (!res.body) throw new Error('no body');
        handlers.onConnection?.('live');
        const parser = new SseParser();
        for await (const chunk of readText(res.body, signal)) {
          for (const msg of parser.push(chunk)) {
            if (msg.event !== 'status') continue;
            let raw: unknown;
            try {
              raw = JSON.parse(msg.data);
            } catch {
              continue;
            }
            const parsed = OrderDetailResponseSchema.safeParse(raw);
            if (!parsed.success) {
              console.error(`Order event does not match the contract; skipped. ${parsed.error.message}`);
              continue;
            }
            failures = 0;
            deliver(parsed.data);
          }
          if (finished) break;
        }
        if (finished || signal.aborted) break;
        failures += 1;
      } catch (e) {
        if (signal.aborted) break;
        if (e instanceof ApiError && (e.code === 'ORDER_NOT_FOUND' || e.code === 'UNAUTHORIZED')) throw e;
        failures += 1;
      }
      handlers.onConnection?.('reconnecting');
      await sleep(Math.min(8000, 500 * 2 ** failures), signal);
      continue;
    }
    handlers.onConnection?.('polling');
    try {
      deliver(await api.getOrder(orderId));
    } catch (e) {
      if (e instanceof ApiError && (e.code === 'ORDER_NOT_FOUND' || e.code === 'UNAUTHORIZED')) throw e;
    }
    await sleep(5000, signal);
  }
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(t), resolve()), { once: true });
  });
}
