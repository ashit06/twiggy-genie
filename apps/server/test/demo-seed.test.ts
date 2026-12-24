import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { users } from '@twiggy/db';
import { loadCatalogData, TEST_SCRYPT_PARAMS, type CatalogData } from '@twiggy/domain';
import { seedDemoAccount } from '../src/demo-seed';
import { chatHttp, eventsOf, orderCount, startRealServer, type RealServer } from './real-harness';

// The optional demo account: created only with DEMO_EMAIL and DEMO_PASSWORD,
// hashed with the auth module's hasher, idempotent, with past orders for "my usual".

let s: RealServer;
let catalogData: CatalogData;
const env = { DEMO_EMAIL: 'Demo@Example.test', DEMO_PASSWORD: 'not-a-real-password-1' };

beforeAll(async () => {
  s = await startRealServer({ config: { llm: { provider: 'mock', model: null, apiKey: null } } });
  catalogData = await loadCatalogData(s.db.db);
});
afterAll(async () => {
  await s?.close();
});

const seed = (e: Record<string, string | undefined>) =>
  seedDemoAccount({ db: s.db, catalogData, env: e, clock: s.clock, scrypt: TEST_SCRYPT_PARAMS });

describe('demo account seed', () => {
  it('does nothing unless both DEMO_EMAIL and DEMO_PASSWORD are set', async () => {
    expect((await seed({})).status).toBe('skipped');
    expect((await seed({ DEMO_EMAIL: 'x@example.test' })).status).toBe('skipped');
    expect((await seed({ DEMO_PASSWORD: 'whatever-123' })).status).toBe('skipped');
    expect((await seed({ DEMO_EMAIL: '  ', DEMO_PASSWORD: 'whatever-123' })).status).toBe('skipped');
  });

  it('creates the account once with a hashed password and three delivered past orders; a rerun changes nothing', async () => {
    const first = await seed(env);
    expect(first).toMatchObject({ status: 'created', ordersAdded: 3 });
    const userId = (first as { userId: string }).userId;

    const [row] = await s.db.db.select().from(users).where(eq(users.id, userId));
    expect(row!.email).toBe('demo@example.test');
    expect(row!.passwordHash).toMatch(/^scrypt\$/);
    expect(row!.passwordHash).not.toContain(env.DEMO_PASSWORD);

    const second = await seed({ ...env, DEMO_PASSWORD: 'a-different-password-2' });
    expect(second).toEqual({ status: 'existing', userId, ordersAdded: 0 });
    expect(await orderCount(s, userId)).toBe(3);

    // The original password still logs in; the rerun did not reset it.
    const login = await fetch(`${s.base}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: env.DEMO_EMAIL, password: env.DEMO_PASSWORD }),
    });
    expect(login.status).toBe(200);
    const cookie = login.headers.getSetCookie().map((c) => c.split(';')[0]!).find((c) => c.startsWith('twg_session='))!;

    const list = (await (await fetch(`${s.base}/api/orders`, { headers: { cookie } })).json()) as { orders: { status: string; items: { dish_id: string }[] }[] };
    expect(list.orders).toHaveLength(3);
    expect(list.orders.every((o) => o.status === 'DELIVERED')).toBe(true);

    // "my usual" previews the most frequent past set, and places nothing by itself.
    const usual = await chatHttp(s, { cookie }, '/api/chat', { message: 'my usual please' });
    const preview = eventsOf(usual, 'preview').at(-1)?.preview;
    expect(preview, usual.text).toBeDefined();
    const sets = list.orders.map((o) => o.items.map((i) => i.dish_id).sort().join(','));
    const counts = new Map<string, number>();
    for (const k of sets) counts.set(k, (counts.get(k) ?? 0) + 1);
    const most = [...counts.entries()].sort((a, b) => b[1] - a[1])[0]![0];
    expect(preview!.items.map((i) => i.dish_id).sort().join(',')).toBe(most);
    expect(await orderCount(s, userId)).toBe(3);
  });
});
