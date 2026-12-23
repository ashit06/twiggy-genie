import type { AddressInfo } from 'node:net';
import { expect } from 'vitest';
import { createAdaptorServer, type ServerType } from '@hono/node-server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { and, count, eq } from 'drizzle-orm';
import {
  AuthResponseSchema,
  ChatStreamEventSchema,
  CreateTokenResponseSchema,
  ErrorBodySchema,
  EvalTokenResponseSchema,
  FakeClock,
  ProfileResponseSchema,
  TOOLS,
  type ChatStreamEvent,
  type DomainError,
  type ToolName,
  type ToolOutput,
} from '@twiggy/contracts';
import { confirmations, orders, type DbHandle } from '@twiggy/db';
import { createTestDb } from '@twiggy/db/testing';
import { TEST_SCRYPT_PARAMS } from '@twiggy/domain';
import { createApp } from '../src/app';
import { testConfig, type AppConfig } from '../src/config';
import { buildContainer, type Container } from '../src/container';

// Real-service harness (integrator). The whole app with SERVICES=real on a
// seeded database, served on a random local port, and driven only through its
// public surfaces: REST over fetch, /mcp with the real MCP client, and the
// NDJSON chat stream. Direct database reads are used only to count rows.

export interface RealServer {
  container: Container;
  db: DbHandle;
  clock: FakeClock;
  base: string;
  close(): Promise<void>;
}

export async function startRealServer(
  opts: { db?: DbHandle; config?: Partial<AppConfig>; start?: string; ownsDb?: boolean; tickerIntervalMs?: number; startTasks?: boolean } = {},
): Promise<RealServer> {
  const db = opts.db ?? (await createTestDb({ seed: true }));
  const clock = new FakeClock(opts.start ?? '2026-06-01T07:00:00.000Z');
  const container = await buildContainer({
    config: testConfig({ services: 'real', ...opts.config }),
    db,
    clock,
    scrypt: TEST_SCRYPT_PARAMS,
    tickerIntervalMs: opts.tickerIntervalMs,
  });
  expect(container.mode).toBe('real');
  if (opts.startTasks) for (const t of container.tasks) t.start();
  const server: ServerType = createAdaptorServer({ fetch: createApp(container, { log: () => {} }).fetch, hostname: '127.0.0.1' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const ownsDb = opts.ownsDb ?? !opts.db;
  return {
    container,
    db,
    clock,
    base,
    async close() {
      for (const t of container.tasks) await t.stop();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      if (ownsDb) await db.close();
    },
  };
}

let seq = 0;
const uniqueEmail = () => `user${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}@example.test`;

export interface WebUser {
  userId: string;
  cookie: string;
}

export async function signupHttp(
  s: RealServer,
  body: { diet: string; allergens?: string[]; city?: string; budget?: number | null; address_text?: string },
): Promise<WebUser> {
  const res = await fetch(`${s.base}/api/auth/signup`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: uniqueEmail(), password: 'password-123', ...body }),
  });
  expect(res.status, await res.clone().text()).toBe(201);
  const auth = AuthResponseSchema.parse(await res.json());
  const cookie = (res.headers.getSetCookie?.() ?? [res.headers.get('set-cookie') ?? ''])
    .map((c) => c.split(';')[0]!)
    .find((c) => c.startsWith('twg_session='));
  expect(cookie).toBeDefined();
  return { userId: auth.user.id, cookie: cookie! };
}

export async function updateProfileHttp(s: RealServer, user: WebUser, body: Record<string, unknown>) {
  const res = await fetch(`${s.base}/api/profile`, {
    method: 'PUT',
    headers: { 'content-type': 'application/json', cookie: user.cookie },
    body: JSON.stringify(body),
  });
  expect(res.status, await res.clone().text()).toBe(200);
  return ProfileResponseSchema.parse(await res.json()).profile;
}

export async function mcpTokenHttp(s: RealServer, user: WebUser): Promise<string> {
  const res = await fetch(`${s.base}/api/tokens`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie: user.cookie },
    body: JSON.stringify({ label: 'test client' }),
  });
  expect(res.status).toBe(201);
  const body = CreateTokenResponseSchema.parse(await res.json());
  expect(body.info.kind).toBe('mcp');
  return body.token;
}

export async function evalTokenHttp(s: RealServer, body: Record<string, unknown>): Promise<string> {
  const res = await fetch(`${s.base}/api/eval/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect(res.status, await res.clone().text()).toBe(200);
  return EvalTokenResponseSchema.parse(await res.json()).token;
}

type AnyResult = { isError?: boolean; content: { type: string; text?: string }[]; structuredContent?: unknown };

export interface Mcp {
  ok<N extends ToolName>(name: N, args?: Record<string, unknown>): Promise<ToolOutput<N>>;
  fail(name: ToolName, args?: Record<string, unknown>): Promise<DomainError>;
  raw(name: ToolName, args?: Record<string, unknown>): Promise<AnyResult>;
  close(): Promise<void>;
}

/** A real MCP client (SDK v2, Streamable HTTP) on the server's /mcp with a bearer token. */
export async function mcpClient(s: RealServer, token: string): Promise<Mcp> {
  const c = new Client({ name: 'integration-test', version: '0.0.0' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${s.base}/mcp`), { requestInit: { headers: { Authorization: `Bearer ${token}` } } }));
  // Listing first makes the client validate every structuredContent against the published schema.
  expect((await c.listTools()).tools).toHaveLength(10);
  const raw = async (name: ToolName, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as AnyResult;
  return {
    raw,
    async ok(name, args = {}) {
      const r = await raw(name, args);
      if (r.isError) throw new Error(`${name} failed: ${r.content[0]?.text}`);
      return TOOLS[name].output.parse(r.structuredContent) as never;
    },
    async fail(name, args = {}) {
      const r = await raw(name, args);
      expect(r.isError, `${name} should fail`).toBe(true);
      return ErrorBodySchema.parse(JSON.parse(r.content[0]!.text!)).error;
    },
    close: () => c.close(),
  };
}

/** Orders in the database for one user (counted, not read through the services). */
export async function orderCount(s: RealServer, userId: string): Promise<number> {
  const [row] = await s.db.db.select({ n: count() }).from(orders).where(eq(orders.userId, userId));
  return Number(row?.n ?? 0);
}

export async function totalOrders(s: RealServer): Promise<number> {
  const [row] = await s.db.db.select({ n: count() }).from(orders);
  return Number(row?.n ?? 0);
}

export async function confirmationUsed(s: RealServer, userId: string, id: string): Promise<boolean> {
  const [row] = await s.db.db
    .select({ usedAt: confirmations.usedAt })
    .from(confirmations)
    .where(and(eq(confirmations.id, id), eq(confirmations.userId, userId)));
  return !!row?.usedAt;
}

/** The user id behind a bearer token, for row counts in assertions only (no public route returns an eval user's id). */
export async function userIdOf(s: RealServer, token: string): Promise<string> {
  const r = await s.container.auth.authenticate(token, ['eval', 'mcp']);
  if (!r.ok) throw new Error('token did not authenticate');
  return r.value.userId;
}

/** First safe dish from a search, plus its restaurant. */
export async function findDish(m: Mcp, args: Record<string, unknown>) {
  const search = await m.ok('search_restaurants', args);
  const r = search.restaurants.find((x) => x.matching_dishes.length > 0);
  expect(r, `no safe match for ${JSON.stringify(args)}`).toBeDefined();
  return { restaurant: r!, dish: r!.matching_dishes[0]! };
}

export interface ChatTurn {
  status: number;
  events: ChatStreamEvent[];
  text: string;
  conversationId: string;
}

export async function chatHttp(
  s: RealServer,
  auth: { cookie?: string; bearer?: string },
  path: '/api/chat' | '/api/chat/confirm',
  body: unknown,
): Promise<ChatTurn> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (auth.cookie) headers.cookie = auth.cookie;
  if (auth.bearer) headers.authorization = `Bearer ${auth.bearer}`;
  const res = await fetch(`${s.base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
  const raw = await res.text();
  if (res.status !== 200) return { status: res.status, events: [], text: raw, conversationId: '' };
  const events = raw
    .trim()
    .split('\n')
    .map((l) => ChatStreamEventSchema.parse(JSON.parse(l)));
  expect(events[0]?.type).toBe('start');
  expect(events.at(-1)?.type).toBe('done');
  const start = events[0] as Extract<ChatStreamEvent, { type: 'start' }>;
  const text = events.flatMap((e) => (e.type === 'text-delta' ? [e.delta] : [])).join('');
  return { status: res.status, events, text, conversationId: start.conversation_id };
}

export const eventsOf = <T extends ChatStreamEvent['type']>(t: ChatTurn, type: T) =>
  t.events.filter((e): e is Extract<ChatStreamEvent, { type: T }> => e.type === type);
