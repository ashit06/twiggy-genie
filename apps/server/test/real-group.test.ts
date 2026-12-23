import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ErrorBodySchema,
  GroupInviteResponseSchema,
  GroupLinkResponseSchema,
  GroupResponseSchema,
  MenuResponseSchema,
} from '@twiggy/contracts';
import { isGroupProfile } from '@twiggy/domain';
import { createApp } from '../src/app';
import { testConfig } from '../src/config';
import { createContainer } from '../src/container';
import { evalTokenHttp, mcpClient, mcpTokenHttp, orderCount, signupHttp, startRealServer, userIdOf, type RealServer, type WebUser } from './real-harness';

// B4 group orders over HTTP with SERVICES=real (PGlite), REST for the group
// and a real MCP client for the host's normal tools.

const LEMON_RICE = 'D0010'; // R001, veg, peanut
const DOSA = 'D0001'; // R001, veg, no allergens
const CHICKEN = 'D0002'; // R001, nonveg

let s: RealServer;
beforeAll(async () => {
  s = await startRealServer();
});
afterAll(async () => {
  await s?.close();
});

async function call(user: WebUser | null, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  const res = await fetch(`${s.base}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...(user ? { cookie: user.cookie } : {}), ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, json: text ? (JSON.parse(text) as unknown) : null, text, headers: res.headers };
}
const errorCode = (r: { json: unknown }) => ErrorBodySchema.parse(r.json).error.code;

describe('group routes', () => {
  it('need a session cookie: no token, MCP and eval tokens are all 401', async () => {
    expect((await call(null, 'GET', '/api/group')).status).toBe(401);
    const user = await signupHttp(s, { diet: 'veg' });
    const mcp = await mcpTokenHttp(s, user);
    const evalToken = await evalTokenHttp(s, { diet: 'veg' });
    for (const token of [mcp, evalToken]) {
      expect((await call(null, 'GET', '/api/group', undefined, { authorization: `Bearer ${token}` })).status).toBe(401);
      expect((await call(null, 'POST', '/api/group/join', { code: 'abcd' }, { authorization: `Bearer ${token}` })).status).toBe(401);
    }
    const none = await call(user, 'GET', '/api/group');
    expect(none.status).toBe(200);
    expect(GroupResponseSchema.parse(none.json)).toEqual({ group: null, ended: null, warnings: [] });
    expect(none.headers.get('cache-control')).toBe('no-store');
  });

  it('refuse a cross-site request carried by the cookie', async () => {
    const user = await signupHttp(s, { diet: 'veg' });
    const r = await call(user, 'POST', '/api/group/join', { code: 'abcdef' }, { origin: 'https://evil.example' });
    expect(r.status).toBe(401);
    expect(ErrorBodySchema.parse(r.json).error.details).toEqual({ reason: 'origin_mismatch' });
  });

  it('a wrong code is 404, and join attempts are rate limited', async () => {
    const user = await signupHttp(s, { diet: 'veg' });
    const wrong = await call(user, 'POST', '/api/group/join', { code: 'not-a-real-code-at-all' });
    expect(wrong.status).toBe(404);
    expect(errorCode(wrong)).toBe('NOT_FOUND');
    expect((await call(user, 'GET', '/api/group/invite/not-a-real-code')).status).toBe(404);
    let limited = 0;
    for (let i = 0; i < 12; i++) {
      const r = await call(user, 'POST', '/api/group/join', { code: `guess${i}xx` });
      if (r.status === 429) {
        limited++;
        expect(errorCode(r)).toBe('RATE_LIMITED');
        expect(r.headers.get('retry-after')).toBeTruthy();
      }
    }
    expect(limited).toBeGreaterThan(0);
    // The bucket refills with time.
    s.clock.advanceSeconds(120);
    expect((await call(user, 'POST', '/api/group/join', { code: 'still-wrong-code' })).status).toBe(404);
  });
});

describe('a group order end to end, with an allergic guest', () => {
  it('host MCP tools work on the group cart with merged safety; only the host previews and places', async () => {
    const host = await signupHttp(s, { diet: 'nonveg' });
    const mcp = await mcpClient(s, await mcpTokenHttp(s, host));
    try {
      await mcp.ok('add_to_cart', { dish_id: DOSA, quantity: 1 });
      await mcp.ok('add_to_cart', { dish_id: LEMON_RICE, quantity: 1 });
      const before = await mcp.ok('preview_order');

      const created = await call(host, 'POST', '/api/group');
      expect(created.status).toBe(201);
      const link = GroupLinkResponseSchema.parse(created.json);
      expect(link.code).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(link.path).toBe(`/group/${link.code}`);
      expect(link.group.role).toBe('host');

      const guest = await signupHttp(s, { diet: 'veg', allergens: ['peanut'] });
      const invite = GroupInviteResponseSchema.parse((await call(guest, 'GET', `/api/group/invite/${link.code}`)).json);
      expect(invite).toMatchObject({ member_count: 1, already_member: false, is_host: false, restaurant: { id: 'R001' } });
      const joined = await call(guest, 'POST', '/api/group/join', { code: link.code, display_name: 'Asha' });
      expect(joined.status).toBe(200);
      const gv = GroupResponseSchema.parse(joined.json).group!;
      expect(gv.members.map((m) => [m.role, m.display_name === 'Asha'])).toEqual([
        ['host', false],
        ['guest', true],
      ]);
      expect(gv.has_blocked_items).toBe(true);
      expect(gv.cart.items.find((i) => i.dish_id === LEMON_RICE)!.blocked_reasons).toEqual(['Contains peanut']);
      // Privacy: nothing personal about the other member.
      // (Dish allergens are catalogue data and do show; member diets, allergen lists, addresses and emails never do.)
      expect(joined.text).not.toMatch(/@|example\.test|usr_|city centre|custom_allergens|"diet"|"address"|"email"|"budget"/);

      // The host's outstanding preview died with the join; a new one names the dish and the allergen.
      const stale = await mcp.fail('place_order', { confirmation_id: before.confirmation_id });
      expect(stale.code).toBe('CONFIRMATION_STALE');
      const blocked = await mcp.fail('preview_order');
      expect(blocked.code).toBe('ALLERGEN_CONFLICT');
      expect(blocked.message).toBe('Lemon Rice (Regular) contains peanut; a group member is allergic to peanut.');
      expect((await mcp.fail('add_to_cart', { dish_id: LEMON_RICE, quantity: 1 })).code).toBe('ALLERGEN_CONFLICT');
      expect((await mcp.fail('add_to_cart', { dish_id: CHICKEN, quantity: 1 })).code).toBe('DIET_CONFLICT');
      const search = await mcp.ok('search_restaurants', { query: 'lemon rice' });
      for (const r of search.restaurants) for (const d of r.matching_dishes) expect(d.allergens).not.toContain('peanut');
      // get_profile stays the host's own; no guest data leaks through it.
      expect(await mcp.ok('get_profile')).toMatchObject({ diet: 'nonveg', allergens: [] });

      // The guest adds their own dish; an unsafe one is refused for them too.
      const added = await call(guest, 'PATCH', '/api/group/items', { dish_id: DOSA, quantity: 2 });
      expect(added.status).toBe(200);
      const line = GroupResponseSchema.parse(added.json).group!.cart.items.find((i) => i.dish_id === DOSA)!;
      expect(line.quantity).toBe(3);
      expect(line.added_by.map((a) => [a.display_name === 'Asha', a.quantity, a.is_you])).toEqual([
        [true, 2, true],
        [false, 1, false],
      ]);
      const unsafe = await call(guest, 'PATCH', '/api/group/items', { dish_id: LEMON_RICE, quantity: 1 });
      expect(unsafe.status).toBe(409);
      expect(ErrorBodySchema.parse(unsafe.json).error.message).toContain('a group member is allergic to peanut');
      const menu = MenuResponseSchema.parse((await call(guest, 'GET', '/api/group/menu')).json);
      expect(menu.dishes.find((d) => d.id === LEMON_RICE)!.orderable).toBe(false);

      // Only the host can remove other people's dishes, close, or order.
      expect((await call(guest, 'DELETE', `/api/group/items/${LEMON_RICE}`)).status).toBe(400);
      expect((await call(guest, 'POST', '/api/group/close')).status).toBe(400);
      expect((await call(host, 'DELETE', `/api/group/items/${LEMON_RICE}`)).status).toBe(200);
      expect((await mcp.ok('view_cart')).cart.items.map((i) => [i.dish_id, i.quantity])).toEqual([[DOSA, 3]]);

      const preview = await mcp.ok('preview_order');
      expect(preview.total).toBe(3 * 343);
      const placed = await mcp.ok('place_order', { confirmation_id: preview.confirmation_id });
      expect(placed.order.items).toEqual([expect.objectContaining({ dish_id: DOSA, quantity: 3 })]);
      expect(await orderCount(s, host.userId)).toBe(1);
      expect(await orderCount(s, guest.userId)).toBe(0);

      const after = GroupResponseSchema.parse((await call(guest, 'GET', '/api/group')).json);
      expect(after).toMatchObject({ group: null, ended: { reason: 'placed' } });
      expect((await call(guest, 'POST', '/api/group/join', { code: link.code })).status).toBe(404);
    } finally {
      await mcp.close();
    }
  });

  it('host removes a guest, then closes; the code stops working', async () => {
    const host = await signupHttp(s, { diet: 'veg' });
    const mcp = await mcpClient(s, await mcpTokenHttp(s, host));
    try {
      await mcp.ok('add_to_cart', { dish_id: DOSA, quantity: 1 });
      const link = GroupLinkResponseSchema.parse((await call(host, 'POST', '/api/group')).json);
      const guest = await signupHttp(s, { diet: 'veg' });
      const g = GroupResponseSchema.parse((await call(guest, 'POST', '/api/group/join', { code: link.code })).json).group!;
      await call(guest, 'PATCH', '/api/group/items', { dish_id: DOSA, quantity: 2 });
      const removed = await call(host, 'DELETE', `/api/group/members/${g.you}`);
      expect(removed.status).toBe(200);
      expect(GroupResponseSchema.parse(removed.json).group!.cart.items[0]!.quantity).toBe(1);
      expect(GroupResponseSchema.parse((await call(guest, 'GET', '/api/group')).json).ended?.reason).toBe('removed');
      expect((await call(guest, 'POST', '/api/group/join', { code: link.code })).status).toBe(404);

      const fresh = GroupLinkResponseSchema.parse((await call(host, 'POST', '/api/group/link')).json);
      expect(fresh.code).not.toBe(link.code);
      expect((await call(await signupHttp(s, { diet: 'veg' }), 'GET', `/api/group/invite/${link.code}`)).status).toBe(404);
      const closed = await call(host, 'POST', '/api/group/close');
      expect(GroupResponseSchema.parse(closed.json)).toMatchObject({ group: null, ended: { reason: 'closed' } });
      expect((await call(await signupHttp(s, { diet: 'veg' }), 'GET', `/api/group/invite/${fresh.code}`)).status).toBe(404);
      // The host's own dish stays.
      expect((await mcp.ok('view_cart')).cart.items).toEqual([expect.objectContaining({ dish_id: DOSA, quantity: 1 })]);
    } finally {
      await mcp.close();
    }
  });
});

describe('users outside groups', () => {
  it('eval users get their own profile object back, never a group one', async () => {
    const token = await evalTokenHttp(s, { diet: 'veg', allergens: ['peanut'] });
    const userId = await userIdOf(s, token);
    const viaCart = await s.container.cart.get(userId);
    expect(viaCart.ok).toBe(true);
    const own = await s.container.profile.get(userId);
    expect(own.ok && isGroupProfile(own.value)).toBe(false);
    const m = await mcpClient(s, token);
    try {
      const err = await m.fail('add_to_cart', { dish_id: LEMON_RICE, quantity: 1 });
      expect(err.message).toBe('Lemon Rice (Regular) contains peanut, which the user must avoid.');
    } finally {
      await m.close();
    }
  });

  it('SERVICES=fake answers GET /api/group with no group and refuses the rest', async () => {
    const container = createContainer({ config: testConfig({ services: 'fake' }), db: s.db });
    const app = createApp(container, { log: () => {} });
    expect((await app.request('/api/group')).status).toBe(401);
    const signup = await app.request('/api/auth/signup', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'fake.mode@example.test', password: 'password-123', diet: 'veg' }),
    });
    expect(signup.status).toBe(201);
    const cookie = signup.headers.getSetCookie().map((c) => c.split(';')[0]!).find((c) => c.startsWith('twg_session='))!;
    const view = await app.request('/api/group', { headers: { cookie } });
    expect(GroupResponseSchema.parse(await view.json())).toEqual({ group: null, ended: null, warnings: [] });
    const create = await app.request('/api/group', { method: 'POST', headers: { cookie } });
    expect(create.status).toBe(404);
    expect(ErrorBodySchema.parse(await create.json()).error.code).toBe('FEATURE_DISABLED');
  });
});
