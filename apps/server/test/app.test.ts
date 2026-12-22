import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import { ErrorBodySchema } from '@twiggy/contracts';
import { createTestDb } from '@twiggy/db/testing';
import type { DbHandle } from '@twiggy/db';
import { createApp } from '../src/app';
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
  it.each([
    ['POST', '/api/auth/signup'],
    ['POST', '/api/auth/login'],
    ['POST', '/api/auth/logout'],
    ['GET', '/api/profile'],
    ['PUT', '/api/profile'],
    ['GET', '/api/tokens'],
    ['POST', '/api/tokens'],
    ['DELETE', '/api/tokens'],
    ['POST', '/api/eval/token'],
    ['GET', '/api/restaurants'],
    ['GET', '/api/restaurants/R001/menu'],
    ['GET', '/api/cart'],
    ['PATCH', '/api/cart/items'],
    ['GET', '/api/orders'],
    ['GET', '/api/orders/ord_1'],
    ['GET', '/api/orders/ord_1/events'],
    ['POST', '/api/chat'],
    ['POST', '/api/chat/confirm'],
    ['POST', '/mcp'],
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
