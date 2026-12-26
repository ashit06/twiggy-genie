import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Hono } from 'hono';
import {
  AuthResponseSchema,
  CreateTokenResponseSchema,
  ErrorBodySchema,
  FakeClock,
  ProfileResponseSchema,
  SESSION_COOKIE,
  TokenListResponseSchema,
  unwrap,
} from '@twiggy/contracts';
import type { DbHandle } from '@twiggy/db';
import { createApp } from '../../app';
import type { Container } from '../../container';
import type { AppEnv } from '../../http/types';
import { requireAuth } from './middleware';
import { RATE_LIMITS } from './rate-limit';
import { createLaneAContainer } from './test-container';

let container: Container;
let handle: DbHandle;
let clock: FakeClock;
let app: ReturnType<typeof createApp>;

const ORIGIN = 'http://localhost';

beforeAll(async () => {
  clock = new FakeClock('2026-03-01T10:00:00.000Z');
  ({ container, handle } = await createLaneAContainer({ clock }));
  app = createApp(container);
});
afterAll(async () => {
  await handle?.close();
});

let ipCounter = 0;
/** Each test uses its own client IP so rate limits do not leak between tests. */
const freshIp = () => `203.0.113.${++ipCounter % 250}`;

function post(path: string, body: unknown, headers: Record<string, string> = {}, method = 'POST') {
  return app.request(path, {
    method,
    headers: { 'content-type': 'application/json', origin: ORIGIN, 'x-forwarded-for': freshIp(), ...headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
}

function cookieFrom(res: Response): string {
  const set = res.headers.get('set-cookie') ?? '';
  const m = new RegExp(`${SESSION_COOKIE}=([^;]*)`).exec(set);
  if (!m) throw new Error(`no session cookie in ${set}`);
  return m[1]!;
}

function deviceFrom(res: Response): string {
  const m = /twg_device=([^;]*)/.exec(res.headers.get('set-cookie') ?? '');
  if (!m) throw new Error('no device cookie');
  return m[1]!;
}

const email = () => `u${Math.random().toString(36).slice(2, 10)}@example.com`;

async function signup(over: Record<string, unknown> = {}) {
  const e = email();
  const res = await post('/api/auth/signup', { email: e, password: 'correct horse', diet: 'veg', ...over });
  expect(res.status).toBe(201);
  const text = await res.text();
  const body = AuthResponseSchema.parse(JSON.parse(text));
  return { email: e, cookie: cookieFrom(res), user: body.user, profile: body.profile, res, text };
}

const withCookie = (cookie: string, headers: Record<string, string> = {}) => ({ cookie: `${SESSION_COOKIE}=${cookie}`, ...headers });

async function errorCode(res: Response) {
  return ErrorBodySchema.parse(await res.json()).error.code;
}

describe('sign up, log in, log out', () => {
  it('signup creates the user and profile, sets an httpOnly Lax cookie, and never returns the token', async () => {
    const { res, profile, user, text } = await signup({ diet: 'Non Veg', city: 'BLR', allergens: ['Nuts'], budget: 400 });
    expect(profile).toMatchObject({ diet: 'nonveg', allergens: ['peanut', 'tree_nut'], budget: 400, address: { city: 'Bengaluru' } });
    expect(user.email).toMatch(/@example\.com$/);
    const set = res.headers.get('set-cookie')!;
    expect(set).toMatch(/HttpOnly/i);
    expect(set).toMatch(/SameSite=Lax/i);
    expect(set).toMatch(/Path=\//);
    expect(set).toMatch(/Max-Age=2592000/);
    expect(set).not.toMatch(/Secure/i); // plain http://localhost
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(Object.keys(JSON.parse(text))).toEqual(['user', 'profile']);
    expect(text).not.toContain(cookieFrom(res));
  });

  it('behind an HTTPS proxy the cookie is Secure', async () => {
    const res = await post('/api/auth/signup', { email: email(), password: 'correct horse', diet: 'veg' }, {
      'x-forwarded-proto': 'https',
      host: 'twiggy.example.com',
      origin: 'https://twiggy.example.com',
    });
    expect(res.status).toBe(201);
    expect(res.headers.get('set-cookie')).toMatch(/Secure/);
  });

  it('the cookie authenticates GET /api/profile and GET /api/auth/me', async () => {
    const s = await signup();
    const profile = await app.request('/api/profile', { headers: withCookie(s.cookie) });
    expect(profile.status).toBe(200);
    expect(ProfileResponseSchema.parse(await profile.json()).profile.user_id).toBe(s.user.id);
    const me = await app.request('/api/auth/me', { headers: withCookie(s.cookie) });
    expect(AuthResponseSchema.parse(await me.json()).user.id).toBe(s.user.id);
  });

  it('login: right password sets a new cookie; wrong password and unknown email give the same 401', async () => {
    const s = await signup();
    const ok = await post('/api/auth/login', { email: s.email.toUpperCase(), password: 'correct horse' });
    expect(ok.status).toBe(200);
    expect(cookieFrom(ok)).not.toBe(s.cookie);
    const wrong = await post('/api/auth/login', { email: s.email, password: 'wrong horse!' });
    const unknown = await post('/api/auth/login', { email: email(), password: 'wrong horse!' });
    expect([wrong.status, unknown.status]).toEqual([401, 401]);
    expect(await wrong.json()).toEqual(await unknown.json());
  });

  it('logout revokes the session and clears the cookie', async () => {
    const s = await signup();
    const out = await post('/api/auth/logout', '', withCookie(s.cookie));
    expect(out.status).toBe(204);
    expect(out.headers.get('set-cookie')).toMatch(new RegExp(`${SESSION_COOKIE}=;.*Max-Age=0`));
    expect((await app.request('/api/profile', { headers: withCookie(s.cookie) })).status).toBe(401);
    // logging out again, or with no cookie, is harmless
    expect((await post('/api/auth/logout', '')).status).toBe(204);
  });

  it.each([
    [{ password: 'correct horse', diet: 'veg' }, 'VALIDATION_ERROR'],
    [{ email: 'bad', password: 'correct horse', diet: 'veg' }, 'VALIDATION_ERROR'],
    [{ email: 'a@b.co', password: 'short', diet: 'veg' }, 'VALIDATION_ERROR'],
    [{ email: 'a@b.co', password: 'correct horse', diet: 'vegan' }, 'UNKNOWN_DIET'],
    [{ email: 'a@b.co', password: 'correct horse', diet: 'veg', city: 'Paris' }, 'UNKNOWN_CITY'],
    [{ email: 'a@b.co', password: 'correct horse', diet: 'veg', budget: 0 }, 'VALIDATION_ERROR'],
  ])('signup %j -> 400 %s', async (body, code) => {
    const res = await post('/api/auth/signup', body);
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe(code);
  });

  it('a taken email is 409 EMAIL_TAKEN', async () => {
    const s = await signup();
    const res = await post('/api/auth/signup', { email: s.email, password: 'another one', diet: 'veg' });
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe('EMAIL_TAKEN');
  });

  it('malformed JSON and oversized bodies are 400 VALIDATION_ERROR', async () => {
    const bad = await post('/api/auth/login', '{not json');
    expect([bad.status, await errorCode(bad)]).toEqual([400, 'VALIDATION_ERROR']);
    const big = await post('/api/auth/signup', { email: 'a@b.co', password: 'x'.repeat(40_000), diet: 'veg' });
    expect([big.status, await errorCode(big)]).toEqual([400, 'VALIDATION_ERROR']);
  });
});

describe('401 for every bad credential', () => {
  it.each([
    ['no credentials', {}],
    ['empty bearer', { authorization: 'Bearer' }],
    ['basic auth', { authorization: 'Basic abc' }],
    ['malformed bearer', { authorization: 'Bearer a b' }],
    ['unknown bearer', { authorization: 'Bearer twg_unknown' }],
    ['unknown cookie', { cookie: `${SESSION_COOKIE}=twg_unknown` }],
    ['junk cookie', { cookie: `${SESSION_COOKIE}=%%%` }],
  ])('%s -> 401 UNAUTHORIZED with WWW-Authenticate', async (_name, headers) => {
    const res = await app.request('/api/profile', { headers });
    expect(res.status).toBe(401);
    expect(await errorCode(res)).toBe('UNAUTHORIZED');
    expect(res.headers.get('www-authenticate')).toMatch(/^Bearer realm="twiggy"/);
  });

  it('a malformed Authorization header is not rescued by a valid cookie', async () => {
    const s = await signup();
    const res = await app.request('/api/profile', { headers: withCookie(s.cookie, { authorization: 'Token abc' }) });
    expect(res.status).toBe(401);
  });

  it('expired session -> 401', async () => {
    const s = await signup();
    clock.advanceMinutes(30 * 24 * 60);
    try {
      expect((await app.request('/api/profile', { headers: withCookie(s.cookie) })).status).toBe(401);
    } finally {
      clock.set('2026-03-01T10:00:00.000Z');
    }
  });

  it('MCP and eval tokens cannot use the session-only REST routes, as bearer or as cookie', async () => {
    const s = await signup();
    const mcp = unwrap(await container.auth.createToken(s.user.id, { label: 'x' })).token;
    const evalToken = unwrap(await container.auth.createEvalToken({ diet: 'veg' })).token;
    for (const t of [mcp, evalToken]) {
      expect((await app.request('/api/profile', { headers: { authorization: `Bearer ${t}` } })).status).toBe(401);
      expect((await app.request('/api/profile', { headers: withCookie(t) })).status).toBe(401);
    }
  });

  it('the cookie only carries session tokens, even where requireAuth accepts other kinds', async () => {
    const s = await signup();
    const mcp = unwrap(await container.auth.createToken(s.user.id, { label: 'x' })).token;
    const evalToken = unwrap(await container.auth.createEvalToken({ diet: 'veg' })).token;
    const internal = unwrap(await container.auth.createInternalToken(s.user.id)).token;
    const anyKind = new Hono<AppEnv>();
    anyKind.use('*', requireAuth(container));
    anyKind.get('/who', (c) => c.json(c.var.auth));
    const bearerKinds = new Hono<AppEnv>();
    bearerKinds.use('*', requireAuth(container, ['mcp', 'eval', 'internal']));
    bearerKinds.get('/mcp', (c) => c.json(c.var.auth));
    for (const t of [mcp, evalToken, internal]) {
      // The same tokens work as bearer, so a 401 below is the cookie rule, not a bad token.
      expect((await anyKind.request('/who', { headers: { authorization: `Bearer ${t}` } })).status).toBe(200);
      expect((await bearerKinds.request('/mcp', { headers: { authorization: `Bearer ${t}` } })).status).toBe(200);
      expect((await anyKind.request('/who', { headers: withCookie(t) })).status).toBe(401);
      expect((await bearerKinds.request('/mcp', { headers: withCookie(t) })).status).toBe(401);
    }
    // A session cookie still works where sessions are accepted.
    expect((await anyKind.request('/who', { headers: withCookie(s.cookie) })).status).toBe(200);
  });

  it('revoked MCP token -> 401 at a bearer endpoint', async () => {
    const s = await signup();
    const probe = new Hono<AppEnv>();
    probe.use('*', requireAuth(container, ['mcp', 'eval']));
    probe.post('/mcp', (c) => c.json(c.var.auth));
    const created = await post('/api/tokens', { label: 'Claude' }, withCookie(s.cookie));
    const { token, info } = CreateTokenResponseSchema.parse(await created.json());
    const call = () => probe.request('/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}` } });
    expect((await call()).status).toBe(200);
    expect((await app.request(`/api/tokens/${info.id}`, { method: 'DELETE', headers: withCookie(s.cookie, { origin: ORIGIN }) })).status).toBe(204);
    expect((await call()).status).toBe(401);
  });
});

describe('MCP token expiry', () => {
  it('expires_in_minutes: the bearer works until then, and gets 401 after', async () => {
    const s = await signup();
    const probe = new Hono<AppEnv>();
    probe.use('*', requireAuth(container, ['mcp', 'eval']));
    probe.post('/mcp', (c) => c.json(c.var.auth));
    const created = await post('/api/tokens', { label: 'Claude', expires_in_minutes: 1440 }, withCookie(s.cookie));
    expect(created.status).toBe(201);
    const { token, info } = CreateTokenResponseSchema.parse(await created.json());
    expect(Date.parse(info.expires_at!) - Date.parse(info.created_at)).toBe(1440 * 60_000);
    const call = () => probe.request('/mcp', { method: 'POST', headers: { authorization: `Bearer ${token}` } });
    expect((await call()).status).toBe(200);
    clock.advanceMinutes(1440);
    try {
      expect((await call()).status).toBe(401);
    } finally {
      clock.set('2026-03-01T10:00:00.000Z');
    }
  });

  it('no expiry when the field is missing; bad values are refused', async () => {
    const s = await signup();
    const plain = CreateTokenResponseSchema.parse(await (await post('/api/tokens', { label: 'x' }, withCookie(s.cookie))).json());
    expect(plain.info.expires_at).toBeNull();
    for (const bad of [0, -1, 1.5, '60', 366 * 1440 + 1]) {
      expect((await post('/api/tokens', { label: 'x', expires_in_minutes: bad }, withCookie(s.cookie))).status).toBe(400);
    }
  });
});

describe('cross-site protection on cookie requests', () => {
  it('a state-changing cookie request from another origin is blocked', async () => {
    const s = await signup();
    const res = await app.request('/api/profile', {
      method: 'PUT',
      headers: withCookie(s.cookie, { origin: 'https://evil.example', 'content-type': 'application/json' }),
      body: JSON.stringify({ diet: 'nonveg' }),
    });
    expect(res.status).toBe(401);
    expect(ErrorBodySchema.parse(await res.json()).error.details).toEqual({ reason: 'origin_mismatch' });
    expect(ProfileResponseSchema.parse(await (await app.request('/api/profile', { headers: withCookie(s.cookie) })).json()).profile.diet).toBe('veg');
  });

  it.each([
    ['Origin: null', { origin: 'null' }],
    ['Sec-Fetch-Site: cross-site without Origin', { 'sec-fetch-site': 'cross-site' }],
    ['Sec-Fetch-Site: same-site without Origin', { 'sec-fetch-site': 'same-site' }],
  ])('%s is blocked', async (_name, headers) => {
    const s = await signup();
    const res = await app.request('/api/tokens', { method: 'POST', headers: withCookie(s.cookie, headers), body: '{}' });
    expect(res.status).toBe(401);
  });

  it.each([
    ['same origin', { origin: ORIGIN }],
    ['same origin through the Vite dev proxy', { origin: 'http://localhost:5173', host: 'localhost:5173' }],
    ['same origin behind an HTTPS proxy', { origin: 'https://twiggy.example.com', host: 'twiggy.example.com', 'x-forwarded-proto': 'https' }],
    ['no Origin, Sec-Fetch-Site: same-origin', { 'sec-fetch-site': 'same-origin' }],
    ['no browser headers at all (curl with a cookie jar)', {}],
  ])('%s is allowed', async (_name, headers) => {
    const s = await signup();
    const res = await app.request('/api/tokens', { method: 'POST', headers: withCookie(s.cookie, headers), body: '{"label":"x"}' });
    expect(res.status).toBe(201);
  });

  it('GET with a cookie from another origin is allowed (read-only)', async () => {
    const s = await signup();
    const res = await app.request('/api/profile', { headers: withCookie(s.cookie, { origin: 'https://evil.example' }) });
    expect(res.status).toBe(200);
  });

  it('login and signup from another origin are blocked (login CSRF)', async () => {
    const s = await signup();
    const login = await post('/api/auth/login', { email: s.email, password: 'correct horse' }, { origin: 'https://evil.example' });
    expect(login.status).toBe(401);
    expect(login.headers.get('set-cookie')).toBeNull();
    const up = await post('/api/auth/signup', { email: email(), password: 'correct horse', diet: 'veg' }, { origin: 'https://evil.example' });
    expect(up.status).toBe(401);
  });

  it('bearer clients pass without Origin, and even with a foreign Origin', async () => {
    const s = await signup();
    const token = unwrap(await container.auth.createToken(s.user.id, { label: 'x' })).token;
    const probe = new Hono<AppEnv>();
    probe.use('*', requireAuth(container));
    probe.post('/write', (c) => c.json(c.var.auth));
    for (const headers of [{}, { origin: 'https://claude.ai' }, { 'sec-fetch-site': 'cross-site' }]) {
      const res = await probe.request('/write', { method: 'POST', headers: { authorization: `Bearer ${token}`, ...headers } });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ userId: s.user.id, kind: 'mcp' });
    }
  });
});

describe('profile', () => {
  it('PUT updates with aliases; bad values are 400', async () => {
    const s = await signup();
    const put = (body: unknown) =>
      app.request('/api/profile', { method: 'PUT', headers: withCookie(s.cookie, { origin: ORIGIN }), body: JSON.stringify(body) });
    const ok = await put({ diet: 'eggitarian', city: 'Bombay', allergens: ['prawns'], budget: null });
    expect(ok.status).toBe(200);
    expect(ProfileResponseSchema.parse(await ok.json()).profile).toMatchObject({
      diet: 'eggetarian',
      allergens: ['shellfish'],
      budget: null,
      address: { city: 'Mumbai', text: 'Mumbai city centre' },
    });
    for (const [body, code] of [
      [{ diet: 'vegan' }, 'UNKNOWN_DIET'],
      [{ city: 'Goa' }, 'UNKNOWN_CITY'],
      [{ budget: 0 }, 'VALIDATION_ERROR'],
      [{ lat: 'north' }, 'VALIDATION_ERROR'],
    ] as const) {
      const res = await put(body);
      expect([res.status, await errorCode(res)]).toEqual([400, code]);
    }
  });

  it('a budget beyond the int4 column, or control characters, are 400 VALIDATION_ERROR, never 500', async () => {
    const s = await signup();
    const put = (body: unknown) =>
      app.request('/api/profile', { method: 'PUT', headers: withCookie(s.cookie, { origin: ORIGIN }), body: JSON.stringify(body) });
    for (const body of [{ budget: 2147483648 }, { budget: 99999999999 }, { budget: 10_000_001 }, { address_text: 'Flat 1\u0000B' }]) {
      const res = await put(body);
      expect([res.status, await errorCode(res)], JSON.stringify(body)).toEqual([400, 'VALIDATION_ERROR']);
    }
    // The largest accepted budget is stored as is.
    const ok = await put({ budget: 10_000_000 });
    expect(ProfileResponseSchema.parse(await ok.json()).profile.budget).toBe(10_000_000);
    // A NUL inside an allergen is not part of the word: it still blocks peanut.
    const nul = await put({ allergens: ['pea\u0000nut'] });
    expect(nul.status).toBe(200);
    expect(ProfileResponseSchema.parse(await nul.json()).profile).toMatchObject({ allergens: ['peanut'], custom_allergens: [] });
  });

  it('signup and login with an out-of-range budget or a NUL byte are 400 or 401, never 500', async () => {
    const big = await post('/api/auth/signup', { email: email(), password: 'correct horse', diet: 'veg', budget: 3000000000 });
    expect([big.status, await errorCode(big)]).toEqual([400, 'VALIDATION_ERROR']);
    const addr = await post('/api/auth/signup', { email: email(), password: 'correct horse', diet: 'veg', address_text: 'a\u0000b' });
    expect([addr.status, await errorCode(addr)]).toEqual([400, 'VALIDATION_ERROR']);
    const login = await post('/api/auth/login', { email: 'a\u0000b@example.com', password: 'correct horse' });
    expect([login.status, await errorCode(login)]).toEqual([401, 'INVALID_CREDENTIALS']);
    const s = await signup();
    const label = await post('/api/tokens', { label: 'Cla\u0000ude' }, withCookie(s.cookie));
    expect([label.status, await errorCode(label)]).toEqual([400, 'VALIDATION_ERROR']);
  });

  it("isolation: each cookie sees and changes only its own profile", async () => {
    const a = await signup({ diet: 'veg', allergens: ['peanut'] });
    const b = await signup({ diet: 'jain' });
    await app.request('/api/profile', { method: 'PUT', headers: withCookie(b.cookie, { origin: ORIGIN }), body: '{"diet":"nonveg","allergens":[]}' });
    const aView = ProfileResponseSchema.parse(await (await app.request('/api/profile', { headers: withCookie(a.cookie) })).json()).profile;
    expect(aView).toEqual(a.profile);
  });
});

describe('MCP tokens over REST', () => {
  it('create shows the token once; list never shows it; revoke by body or by path', async () => {
    const s = await signup();
    const h = withCookie(s.cookie, { origin: ORIGIN });
    const one = CreateTokenResponseSchema.parse(await (await app.request('/api/tokens', { method: 'POST', headers: h, body: '{"label":"Claude Desktop"}' })).json());
    const two = CreateTokenResponseSchema.parse(await (await app.request('/api/tokens', { method: 'POST', headers: h, body: '' })).json());
    expect(one.token).toMatch(/^twg_/);
    expect(two.info.label).toBe('MCP client');
    const listRes = await app.request('/api/tokens', { headers: h });
    const listText = await listRes.text();
    expect(listText).not.toContain(one.token);
    expect(TokenListResponseSchema.parse(JSON.parse(listText)).tokens.map((t) => t.id).sort()).toEqual([one.info.id, two.info.id].sort());
    expect((await app.request('/api/tokens', { method: 'DELETE', headers: h, body: JSON.stringify({ id: one.info.id }) })).status).toBe(204);
    expect((await app.request(`/api/tokens/${two.info.id}`, { method: 'DELETE', headers: h })).status).toBe(204);
    const after = TokenListResponseSchema.parse(await (await app.request('/api/tokens', { headers: h })).json()).tokens;
    expect(after.every((t) => t.revoked_at !== null)).toBe(true);
  });

  it("isolation: B cannot see or revoke A's tokens", async () => {
    const a = await signup();
    const b = await signup();
    const token = CreateTokenResponseSchema.parse(
      await (await app.request('/api/tokens', { method: 'POST', headers: withCookie(a.cookie, { origin: ORIGIN }), body: '{"label":"a"}' })).json(),
    );
    const bList = TokenListResponseSchema.parse(await (await app.request('/api/tokens', { headers: withCookie(b.cookie) })).json());
    expect(bList.tokens).toEqual([]);
    const del = await app.request(`/api/tokens/${token.info.id}`, { method: 'DELETE', headers: withCookie(b.cookie, { origin: ORIGIN }) });
    expect([del.status, await errorCode(del)]).toEqual([404, 'TOKEN_NOT_FOUND']);
    expect((await container.auth.authenticate(token.token)).ok).toBe(true);
  });

  it('DELETE /api/tokens without an id is 400', async () => {
    const s = await signup();
    const res = await app.request('/api/tokens', { method: 'DELETE', headers: withCookie(s.cookie, { origin: ORIGIN }), body: '{}' });
    expect([res.status, await errorCode(res)]).toEqual([400, 'VALIDATION_ERROR']);
  });
});

describe('rate limits', () => {
  it('login is limited per IP, answers 429 with Retry-After, and refills over time', async () => {
    const ip = '198.51.100.7';
    const attempt = () => post('/api/auth/login', { email: email(), password: 'whatever!' }, { 'x-forwarded-for': ip });
    for (let i = 0; i < RATE_LIMITS.login.capacity; i++) expect((await attempt()).status).toBe(401);
    const limited = await attempt();
    expect(limited.status).toBe(429);
    expect(await errorCode(limited)).toBe('RATE_LIMITED');
    expect(Number(limited.headers.get('retry-after'))).toBeGreaterThan(0);
    clock.advanceSeconds(Math.ceil(1 / RATE_LIMITS.login.refillPerSecond));
    try {
      expect((await attempt()).status).toBe(401);
    } finally {
      clock.set('2026-03-01T10:00:00.000Z');
    }
  });

  it('login is limited per email across IPs', async () => {
    const e = email();
    for (let i = 0; i < RATE_LIMITS.loginEmail.capacity; i++) {
      expect((await post('/api/auth/login', { email: e, password: 'wrong one!' })).status).toBe(401);
    }
    expect((await post('/api/auth/login', { email: e, password: 'wrong one!' })).status).toBe(429);
  });

  it('strangers filling the per-email bucket cannot lock out a browser that signed in before', async () => {
    const s = await signup();
    const device = deviceFrom(s.res);
    // Ten wrong guesses from ten IPs fill the shared bucket for this email.
    for (let i = 0; i < RATE_LIMITS.loginEmail.capacity; i++) {
      expect((await post('/api/auth/login', { email: s.email, password: 'wrong one!' })).status).toBe(401);
    }
    expect((await post('/api/auth/login', { email: s.email, password: 'correct horse' })).status).toBe(429);
    // The owner's browser, from a fresh IP, still gets in and keeps its device id.
    const owner = await post('/api/auth/login', { email: s.email, password: 'correct horse' }, { cookie: `twg_device=${device}` });
    expect(owner.status).toBe(200);
    expect(deviceFrom(owner)).toBe(device);
    // A made-up device id, or one trusted for another email, gets the shared bucket.
    const other = await signup();
    for (const forged of ['twg_madeup', deviceFrom(other.res)]) {
      const res = await post('/api/auth/login', { email: s.email, password: 'correct horse' }, { cookie: `twg_device=${forged}` });
      expect(res.status).toBe(429);
    }
  });

  it('a trusted device has its own per-email limit', async () => {
    const s = await signup();
    const cookie = `twg_device=${deviceFrom(s.res)}`;
    for (let i = 0; i < RATE_LIMITS.loginDevice.capacity; i++) {
      expect((await post('/api/auth/login', { email: s.email, password: 'wrong one!' }, { cookie })).status).toBe(401);
    }
    expect((await post('/api/auth/login', { email: s.email, password: 'wrong one!' }, { cookie })).status).toBe(429);
    // Its failures did not touch the shared bucket.
    expect((await post('/api/auth/login', { email: s.email, password: 'correct horse' })).status).toBe(200);
  });

  it('signup is limited per IP', async () => {
    const ip = '198.51.100.8';
    for (let i = 0; i < RATE_LIMITS.signup.capacity; i++) {
      await post('/api/auth/signup', { email: 'bad', password: 'x', diet: 'veg' }, { 'x-forwarded-for': ip });
    }
    expect((await post('/api/auth/signup', { email: 'bad', password: 'x', diet: 'veg' }, { 'x-forwarded-for': ip })).status).toBe(429);
  });
});

describe('allergen list caps on every entry (attack finding 4)', () => {
  const many = Array.from({ length: 31 }, (_, i) => `zq${i}`);

  it('signup refuses more than 30 allergens and an entry over 60 characters', async () => {
    const tooMany = await post('/api/auth/signup', { email: email(), password: 'correct horse', diet: 'veg', allergens: many });
    expect(tooMany.status).toBe(400);
    expect(await errorCode(tooMany)).toBe('VALIDATION_ERROR');
    const tooLong = await post('/api/auth/signup', { email: email(), password: 'correct horse', diet: 'veg', allergens: ['x'.repeat(61)] });
    expect(tooLong.status).toBe(400);
  });

  it('PUT /api/profile refuses the same, keeps the old list, and dedupes a valid one', async () => {
    const s = await signup({ allergens: ['peanut'] });
    const put = (allergens: unknown) => post('/api/profile', { allergens }, withCookie(s.cookie), 'PUT');
    const res = await put(many);
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe('VALIDATION_ERROR');
    const ok = await put(['Moongfali', 'moongfali ', 'doodh']);
    expect(ok.status).toBe(200);
    const body = (await ok.json()) as { profile: { allergens: string[]; custom_allergens: string[] } };
    expect(body.profile).toMatchObject({ allergens: ['dairy', 'peanut'], custom_allergens: [] });
  });
});
