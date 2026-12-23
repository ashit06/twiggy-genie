import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { ErrorBodySchema } from '@twiggy/contracts';
import { createTestDb } from '@twiggy/db/testing';
import type { DbHandle } from '@twiggy/db';
import { createApp, ROUTE_MODULES } from '../src/app';
import { mountIsolated, ownsPath } from '../src/http/mount';
import { sendCode } from '../src/http/errors';
import { testConfig } from '../src/config';
import { createContainer, type Container } from '../src/container';
import { requireAuth } from '../src/routes/auth/middleware';
import type { AppEnv } from '../src/http/types';

let seeded: DbHandle;
let empty: DbHandle;
let container: Container;

beforeAll(async () => {
  [seeded, empty] = await Promise.all([createTestDb({ seed: true }), createTestDb()]);
  container = createContainer({ config: testConfig(), db: seeded });
});
afterAll(async () => {
  await Promise.all([seeded?.close(), empty?.close()]);
});

describe('health', () => {
  it('GET /healthz returns 200', async () => {
    const res = await createApp(container).request('/healthz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
  });

  it('GET /readyz is 200 with 120 restaurants seeded', async () => {
    const res = await createApp(container).request('/readyz');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, restaurants: 120, reason: null });
  });

  it('GET /readyz is 503 on an unseeded database', async () => {
    const app = createApp(createContainer({ config: testConfig(), db: empty }));
    const res = await app.request('/readyz');
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ ok: false, restaurants: 0 });
  });

  it('GET /readyz is 503 when the database is gone', async () => {
    const gone = await createTestDb();
    await gone.close();
    const res = await createApp(createContainer({ config: testConfig(), db: gone })).request('/readyz');
    expect(res.status).toBe(503);
  });
});

describe('route modules are mounted', () => {
  // Each real route answers without credentials with its own auth status:
  // 401 UNAUTHORIZED when it needs a token, a 400 VALIDATION_ERROR on an empty
  // body when it is public, 204 for logout. Never 404 (unmounted) or 501 (stub).
  it.each([
    ['POST', '/api/auth/signup', 400, 'VALIDATION_ERROR'],
    ['POST', '/api/auth/login', 400, 'VALIDATION_ERROR'],
    ['GET', '/api/auth/me', 401, 'UNAUTHORIZED'],
    ['GET', '/api/profile', 401, 'UNAUTHORIZED'],
    ['PUT', '/api/profile', 401, 'UNAUTHORIZED'],
    ['GET', '/api/tokens', 401, 'UNAUTHORIZED'],
    ['POST', '/api/tokens', 401, 'UNAUTHORIZED'],
    ['DELETE', '/api/tokens', 401, 'UNAUTHORIZED'],
    ['DELETE', '/api/tokens/tok_1', 401, 'UNAUTHORIZED'],
    ['POST', '/api/eval/token', 400, 'VALIDATION_ERROR'],
    ['GET', '/api/restaurants', 401, 'UNAUTHORIZED'],
    ['GET', '/api/restaurants/R001/menu', 401, 'UNAUTHORIZED'],
    ['GET', '/api/cart', 401, 'UNAUTHORIZED'],
    ['PATCH', '/api/cart/items', 401, 'UNAUTHORIZED'],
    ['GET', '/api/orders', 401, 'UNAUTHORIZED'],
    ['GET', '/api/orders/ord_1', 401, 'UNAUTHORIZED'],
    ['GET', '/api/orders/ord_1/events', 401, 'UNAUTHORIZED'],
  ] as const)('%s %s is mounted and answers %i %s without credentials', async (method, path, status, code) => {
    const res = await createApp(container).request(path, { method });
    expect(res.status).toBe(status);
    expect(ErrorBodySchema.parse(await res.json()).error.code).toBe(code);
  });

  it('POST /mcp is mounted and asks for a bearer token', async () => {
    const res = await createApp(container).request('/mcp', { method: 'POST' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer realm="twiggy-genie"');
    expect(ErrorBodySchema.parse(await res.json()).error.code).toBe('UNAUTHORIZED');
  });

  it('POST /api/auth/logout is mounted and answers 204 without a session', async () => {
    const res = await createApp(container).request('/api/auth/logout', { method: 'POST' });
    expect(res.status).toBe(204);
  });

  it.each([
    ['POST', '/api/chat'],
    ['POST', '/api/chat/confirm'],
  ])('%s %s answers with the stub (501 NOT_IMPLEMENTED)', async (method, path) => {
    const res = await createApp(container).request(path, { method });
    expect(res.status).toBe(501);
    expect(ErrorBodySchema.parse(await res.json()).error.code).toBe('NOT_IMPLEMENTED');
  });

  it('unknown API routes get a JSON 404', async () => {
    const res = await createApp(container).request('/api/nope');
    expect(res.status).toBe(404);
    expect(ErrorBodySchema.parse(await res.json()).error.code).toBe('NOT_FOUND');
  });
});

describe('route modules are isolated from each other', () => {
  // A guard module mounted first with use('*') must not reach other modules.
  const build = () => {
    const guarded = new Hono<AppEnv>();
    guarded.use('*', async (c) => sendCode(c, 'UNAUTHORIZED', 'guarded'));
    guarded.get('/profile', (c) => c.text('profile'));
    const open = new Hono<AppEnv>();
    open.post('/eval/token', (c) => c.text('token'));
    open.get('/eval/boom', () => {
      throw new Error('boom');
    });
    const other = new Hono<AppEnv>();
    other.get('/restaurants', (c) => c.text('restaurants'));
    const app = new Hono<AppEnv>();
    const handlers = {
      notFound: (c: Parameters<typeof sendCode>[0]) => sendCode(c, 'NOT_FOUND', 'No such API route.'),
      onError: (_e: Error, c: Parameters<typeof sendCode>[0]) => sendCode(c, 'INTERNAL', 'Something went wrong.'),
    };
    mountIsolated(app, '/api', ['/api/profile'], guarded, handlers);
    mountIsolated(app, '/api', ['/api/eval'], open, handlers);
    mountIsolated(app, '/api', ['/api/restaurants'], other, handlers);
    return app;
  };

  it("a module's use('*') guards its own routes only", async () => {
    const app = build();
    expect((await app.request('/api/profile')).status).toBe(401);
    const token = await app.request('/api/eval/token', { method: 'POST' });
    expect([token.status, await token.text()]).toEqual([200, 'token']);
    const list = await app.request('/api/restaurants');
    expect([list.status, await list.text()]).toEqual([200, 'restaurants']);
  });

  it('unknown paths and thrown errors inside a module get JSON errors', async () => {
    const app = build();
    const missing = await app.request('/api/eval/nope');
    expect(missing.status).toBe(404);
    expect(ErrorBodySchema.parse(await missing.json()).error.code).toBe('NOT_FOUND');
    const boom = await app.request('/api/eval/boom');
    expect(boom.status).toBe(500);
    expect(ErrorBodySchema.parse(await boom.json()).error.code).toBe('INTERNAL');
  });

  it('every route a module declares lies under the prefixes app.ts forwards to it', () => {
    for (const m of ROUTE_MODULES) {
      for (const r of m.factory(container).routes) {
        if (r.path === '*' || r.path === '/*') continue; // module-wide middleware
        const full = r.path === '/' ? m.base : `${m.base}${r.path}`;
        expect(ownsPath(m.prefixes, full), `${m.name}: ${r.method} ${full}`).toBe(true);
      }
    }
  });
});

describe('requireAuth (Phase 0 version, on fake AuthService)', () => {
  const app = () => {
    const a = new Hono<AppEnv>();
    a.use('/me', requireAuth(container));
    a.get('/me', (c) => c.json(c.var.auth));
    return a;
  };

  it('accepts a bearer token and sets the caller', async () => {
    const t = await container.auth.createEvalToken({ diet: 'veg' });
    if (!t.ok) throw new Error(t.error.message);
    const res = await app().request('/me', { headers: { authorization: `Bearer ${t.value.token}` } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ userId: t.value.userId, kind: 'eval' });
  });

  it.each([undefined, 'Bearer', 'Bearer twg_unknown', 'Basic abc'])('rejects authorization %s with 401', async (header) => {
    const res = await app().request('/me', { headers: header ? { authorization: header } : {} });
    expect(res.status).toBe(401);
    expect(ErrorBodySchema.parse(await res.json()).error.code).toBe('UNAUTHORIZED');
  });
});
