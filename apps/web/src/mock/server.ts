import {
  AuthResponseSchema,
  CHAT_STREAM_CONTENT_TYPE,

  CartResponseSchema,
  ChatConfirmRequestSchema,
  ChatRequestSchema,
  CreateTokenRequestSchema,
  CreateTokenResponseSchema,
  ErrorBodySchema,
  GroupResponseSchema,
  HTTP_STATUS,
  HealthResponseSchema,
  LoginRequestSchema,
  MenuResponseSchema,
  ORDER_SSE_EVENT,
  OrderDetailResponseSchema,
  OrdersListResponseSchema,
  PatchCartItemsRequestSchema,
  PatchCartItemsResponseSchema,
  ProfileResponseSchema,
  ProfileUpdateSchema,
  RestaurantsResponseSchema,
  SignupRequestSchema,
  TokenListResponseSchema,
  parseToolInput,
  type DomainError,
  type ErrorCode,
  type Profile,
} from '@twiggy/contracts';
import { MockBackend, newId, type MockConfig } from './backend';
import { EventWriter, MockGenie, type ScriptHooks } from './genie';
import { normaliseAllergens, normaliseCity, normaliseDiet } from './guards';

// MOCK ONLY (dev and tests). Answers the REST routes, the NDJSON chat stream
// and the order SSE stream in the browser. Every response body, stream event
// and SSE payload is parsed with its contract schema before it is sent, so
// the UI is only ever tested against contract-valid data. A violation
// becomes a 500 with "MOCK CONTRACT VIOLATION" in the console, which fails
// the Playwright suite.

interface Schema {
  parse(value: unknown): unknown;
}

export interface MockRequestLog {
  method: string;
  path: string;
  body: unknown;
}

export class MockServer {
  readonly backend: MockBackend;
  readonly hooks: ScriptHooks = { failNext: null, nextReply: null };
  readonly requests: MockRequestLog[] = [];
  /** Test hook: the next request whose path starts with one of these fails once with a 500. */
  readonly failPaths: string[] = [];
  private readonly genie: MockGenie;

  constructor(
    readonly config: MockConfig,
    storage: Storage | null,
  ) {
    this.backend = new MockBackend(config, storage);
    this.genie = new MockGenie(this.backend, this.hooks);
  }

  async handle(request: Request): Promise<Response> {
    const url = new URL(request.url);
    let body: unknown = undefined;
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      const text = await request.text();
      try {
        body = text ? JSON.parse(text) : undefined;
      } catch {
        return this.error('VALIDATION_ERROR', 'Body is not JSON.');
      }
    }
    this.requests.push({ method: request.method, path: url.pathname, body });
    const failAt = this.failPaths.findIndex((p) => url.pathname.startsWith(p));
    if (failAt >= 0) {
      this.failPaths.splice(failAt, 1);
      return this.error('INTERNAL', 'The kitchen dropped that request. Please try again.');
    }
    try {
      return await this.route(request.method, url, body);
    } catch (e) {
      console.error('MOCK CONTRACT VIOLATION', url.pathname, e);
      return new Response(JSON.stringify({ error: { code: 'INTERNAL', message: 'Mock contract violation', details: {}, next_step: null } }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }

  private json(schema: Schema, value: unknown, status = 200): Response {
    return new Response(JSON.stringify(schema.parse(value)), { status, headers: { 'Content-Type': 'application/json' } });
  }

  private error(code: ErrorCode, message: string, next_step: string | null = null, details: Record<string, unknown> = {}): Response {
    return this.fromError({ code, message, details, next_step });
  }

  private fromError(e: DomainError): Response {
    return this.json(ErrorBodySchema, { error: e }, HTTP_STATUS[e.code]);
  }

  private validation(message: string): Response {
    return this.error('VALIDATION_ERROR', message);
  }

  private async route(method: string, url: URL, body: unknown): Promise<Response> {
    const path = url.pathname;
    const b = this.backend;
    if (path === '/healthz') return this.json(HealthResponseSchema, { ok: true });

    if (method === 'POST' && path === '/api/auth/signup') {
      const parsed = SignupRequestSchema.safeParse(body);
      if (!parsed.success) return this.validation(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
      const req = parsed.data;
      const diet = normaliseDiet(req.diet);
      if (!diet) return this.error('UNKNOWN_DIET', `Unknown diet "${req.diet}".`);
      const city = req.city ? normaliseCity(req.city) : 'Bengaluru';
      if (!city) return this.error('UNKNOWN_CITY', `We do not deliver to "${req.city}" yet.`);
      if (Object.values(b.db.users).some((u) => u.user.email === req.email)) {
        return this.error('EMAIL_TAKEN', 'An account with this email already exists.', 'Log in instead.');
      }
      const id = newId('usr_');
      const { allergens, custom } = normaliseAllergens(req.allergens);
      const address = { ...b.defaultAddress(city), ...(req.address_text ? { text: req.address_text } : {}) };
      const profile: Profile = {
        user_id: id,
        diet,
        allergens,
        custom_allergens: custom,
        budget: req.budget ?? null,
        address,
        updated_at: b.iso(),
      };
      const user = { id, email: req.email, is_eval: false, created_at: b.iso() };
      b.db.users[id] = { user, password: req.password, profile };
      b.db.session = id;
      b.save();
      return this.json(AuthResponseSchema, { user, profile }, 201);
    }

    if (method === 'POST' && path === '/api/auth/login') {
      const parsed = LoginRequestSchema.safeParse(body);
      if (!parsed.success) return this.validation('Email and password are required.');
      const found = Object.values(b.db.users).find((u) => u.user.email === parsed.data.email && u.password === parsed.data.password);
      if (!found) return this.error('INVALID_CREDENTIALS', 'Email or password is wrong.');
      b.db.session = found.user.id;
      b.save();
      return this.json(AuthResponseSchema, { user: found.user, profile: found.profile });
    }

    if (method === 'POST' && path === '/api/auth/logout') {
      b.db.session = null;
      b.save();
      return new Response(null, { status: 204 });
    }

    const me = b.currentUser();
    if (path.startsWith('/api/')) {
      if (!me) return this.error('UNAUTHORIZED', 'Please log in.');
    } else {
      return this.error('NOT_FOUND', 'Not found.');
    }
    const userId = me.user.id;

    if (path === '/api/profile') {
      if (method === 'GET') return this.json(ProfileResponseSchema, { profile: me.profile });
      if (method === 'PUT') {
        const parsed = ProfileUpdateSchema.safeParse(body);
        if (!parsed.success) return this.validation(parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
        const u = parsed.data;
        const p = { ...me.profile };
        if (u.diet !== undefined) {
          const diet = normaliseDiet(u.diet);
          if (!diet) return this.error('UNKNOWN_DIET', `Unknown diet "${u.diet}".`);
          p.diet = diet;
        }
        if (u.allergens !== undefined) {
          const n = normaliseAllergens(u.allergens);
          p.allergens = n.allergens;
          p.custom_allergens = n.custom;
        }
        if (u.budget !== undefined) p.budget = u.budget;
        if (u.city !== undefined) {
          const city = normaliseCity(u.city);
          if (!city) return this.error('UNKNOWN_CITY', `We do not deliver to "${u.city}" yet.`);
          if (city !== p.address.city) p.address = b.defaultAddress(city);
        }
        if (u.address_text !== undefined) p.address = { ...p.address, text: u.address_text };
        if (u.lat !== undefined && u.lng !== undefined) p.address = { ...p.address, lat: u.lat, lng: u.lng };
        p.updated_at = b.iso();
        b.db.users[userId]!.profile = p;
        b.save();
        return this.json(ProfileResponseSchema, { profile: p });
      }
    }

    if (path === '/api/tokens') {
      const list = (b.db.tokens[userId] ??= []);
      if (method === 'GET') return this.json(TokenListResponseSchema, { tokens: [...list].reverse() });
      if (method === 'POST') {
        const parsed = CreateTokenRequestSchema.safeParse(body ?? {});
        if (!parsed.success) return this.validation('Check the token name and expiry.');
        const info = {
          id: newId('tok_'),
          kind: 'mcp' as const,
          label: parsed.data.label,
          created_at: b.iso(),
          expires_at: parsed.data.expires_in_minutes === null ? null : new Date(Date.parse(b.iso()) + parsed.data.expires_in_minutes * 60_000).toISOString(),
          revoked_at: null,
          last_used_at: null,
        };
        list.push(info);
        b.save();
        return this.json(CreateTokenResponseSchema, { token: newId('twg_', 24), info }, 201);
      }
    }
    const tokenMatch = /^\/api\/tokens\/([^/]+)$/.exec(path);
    if (tokenMatch && method === 'DELETE') {
      const t = (b.db.tokens[userId] ?? []).find((x) => x.id === decodeURIComponent(tokenMatch[1]!) && !x.revoked_at);
      if (!t) return this.error('TOKEN_NOT_FOUND', 'No such token.');
      t.revoked_at = b.iso();
      b.save();
      return new Response(null, { status: 204 });
    }

    if (method === 'GET' && path === '/api/restaurants') {
      const raw = Object.fromEntries(url.searchParams.entries());
      const parsed = parseToolInput('search_restaurants', raw);
      if (!parsed.success) return this.validation('Bad search parameters.');
      const q = parsed.data;
      return this.json(
        RestaurantsResponseSchema,
        b.search(userId, {
          query: q.query,
          cuisine: q.cuisine,
          vegOnly: q.veg_only,
          maxPrice: q.max_price,
          minSpice: q.min_spice,
          maxSpice: q.max_spice,
          includeClosed: q.include_closed,
          limit: q.limit,
        }),
      );
    }
    const menuMatch = /^\/api\/restaurants\/([^/]+)\/menu$/.exec(path);
    if (method === 'GET' && menuMatch) {
      const r = b.menu(userId, decodeURIComponent(menuMatch[1]!));
      return r.ok ? this.json(MenuResponseSchema, r.value) : this.fromError(r.error);
    }

    // B4 group orders: the mock has none. GET answers "no group" so the cart
    // panel renders as before; everything else is refused, like SERVICES=fake.
    if (method === 'GET' && path === '/api/group') return this.json(GroupResponseSchema, { group: null, ended: null, warnings: [] });
    if (path === '/api/group' || path.startsWith('/api/group/')) return this.error('FEATURE_DISABLED', 'Group orders are not available in the mock.');
    if (method === 'GET' && path === '/api/cart') return this.json(CartResponseSchema, { cart: b.cart(userId), warnings: b.cartWarnings(userId) });
    if (method === 'PATCH' && path === '/api/cart/items') {
      const parsed = PatchCartItemsRequestSchema.safeParse(body);
      if (!parsed.success) return this.validation('dish_id and quantity are required.');
      const r = b.setQuantity(userId, parsed.data.dish_id, parsed.data.quantity);
      return r.ok ? this.json(PatchCartItemsResponseSchema, { cart: r.value, warnings: b.cartWarnings(userId) }) : this.fromError(r.error);
    }

    if (method === 'GET' && path === '/api/orders') {
      const orders = b.orderIds(userId).map((id) => {
        const t = b.track(userId, id);
        if (!t.ok) throw new Error('order vanished');
        return t.value.order;
      });
      return this.json(OrdersListResponseSchema, { orders });
    }
    const eventsMatch = /^\/api\/orders\/([^/]+)\/events$/.exec(path);
    if (method === 'GET' && eventsMatch) return this.orderEvents(userId, decodeURIComponent(eventsMatch[1]!));
    const orderMatch = /^\/api\/orders\/([^/]+)$/.exec(path);
    if (method === 'GET' && orderMatch) {
      const r = b.track(userId, decodeURIComponent(orderMatch[1]!));
      return r.ok ? this.json(OrderDetailResponseSchema, r.value) : this.fromError(r.error);
    }

    if (method === 'POST' && path === '/api/chat') {
      const parsed = ChatRequestSchema.safeParse(body);
      if (!parsed.success) return this.validation('message is required (1 to 4000 characters).');
      return this.stream((w) => this.genie.turn(w, userId, parsed.data.conversation_id, parsed.data.message));
    }
    if (method === 'POST' && path === '/api/chat/confirm') {
      const parsed = ChatConfirmRequestSchema.safeParse(body);
      if (!parsed.success) return this.validation('conversation_id and confirmation_id are required.');
      return this.stream((w) => this.genie.confirm(w, userId, parsed.data.conversation_id, parsed.data.confirmation_id, parsed.data.stage));
    }

    return this.error('NOT_FOUND', `No route for ${method} ${path}.`);
  }

  private stream(run: (w: EventWriter) => Promise<void>): Response {
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        const w = new EventWriter((line) => controller.enqueue(encoder.encode(line)), this.config.delayMs);
        run(w)
          .catch((e: unknown) => console.error('MOCK CONTRACT VIOLATION in chat stream', e))
          .finally(() => controller.close());
      },
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': CHAT_STREAM_CONTENT_TYPE } });
  }

  private orderEvents(userId: string, orderId: string): Response {
    const first = this.backend.track(userId, orderId);
    if (!first.ok) return this.fromError(first.error);
    const encoder = new TextEncoder();
    let timer: ReturnType<typeof setInterval> | undefined;
    const body = new ReadableStream<Uint8Array>({
      start: (controller) => {
        let last = '';
        const tick = () => {
          const r = this.backend.track(userId, orderId);
          if (!r.ok) return;
          const payload = OrderDetailResponseSchema.parse(r.value);
          if (payload.status !== last) {
            last = payload.status;
            controller.enqueue(encoder.encode(`event: ${ORDER_SSE_EVENT}\ndata: ${JSON.stringify(payload)}\n\n`));
          }
          if (payload.status === 'DELIVERED' || payload.status === 'CANCELLED') {
            clearInterval(timer);
            controller.close();
          }
        };
        tick();
        timer = setInterval(tick, 250);
      },
      cancel: () => clearInterval(timer),
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  }
}

