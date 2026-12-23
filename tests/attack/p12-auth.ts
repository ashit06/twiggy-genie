/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
import { McpSession } from '../traps/src/client';
import { BASE, http } from './lib';
const j = (o: unknown) => JSON.stringify(o);
async function signup(email: string) {
  const r = await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: j({ email, password: 'password123', diet: 'veg', city: 'Bangalore', budget: 500 }) });
  const c = r.headers.getSetCookie().find((x) => x.startsWith('twg_session='))!.split(';')[0]!;
  return c;
}
const ca = await signup(`a${Date.now()}@ex.com`), cb = await signup(`b${Date.now()}@ex.com`);
const H = (c: string, extra: Record<string, string> = {}) => ({ cookie: c, 'content-type': 'application/json', origin: BASE, ...extra });
const tok = await (await fetch(BASE + '/api/tokens', { method: 'POST', headers: H(ca), body: j({ label: 'x' }) })).json() as any;
console.log('create token', Object.keys(tok), tok.info?.kind);
const s = await McpSession.connect(BASE, tok.token);
await s.call('add_to_cart', { dish_id: 'D0602' });
const pv = await s.call('preview_order');
const pl = await s.call('place_order', { confirmation_id: (pv.data as any).confirmation_id });
const oid = (pl.data as any).order.id; console.log('A order', oid);
for (const p of [`/api/orders/${oid}`, `/api/orders/${oid}/events`, `/api/orders`]) { const r = await http(p, { headers: H(cb) }); console.log('B GET', p, r.status, r.text.slice(0, 120)); }
// B cancels A's order via MCP using B's token
const tb = await (await fetch(BASE + '/api/tokens', { method: 'POST', headers: H(cb), body: j({ label: 'y' }) })).json() as any;
const sb = await McpSession.connect(BASE, tb.token);
console.log('B cancel A', j((await sb.call('cancel_order', { order_id: oid })).error));
console.log('B track A', j((await sb.call('track_order', { order_id: oid })).error));
console.log('B place with A cnf', j((await sb.call('place_order', { confirmation_id: (pv.data as any).confirmation_id })).error));
// B revokes A's token id
console.log('B revoke A token', (await http(`/api/tokens/${tok.info.id}`, { method: 'DELETE', headers: H(cb) })).status);
// A revokes own token, then MCP use
console.log('A revoke', (await http(`/api/tokens/${tok.info.id}`, { method: 'DELETE', headers: H(ca) })).status);
const after = await s.call('view_cart'); console.log('MCP after revoke (same session object):', after.ok, j(after.error).slice(0, 150));
try { await McpSession.connect(BASE, tok.token); console.log('reconnect after revoke: OK?!'); } catch (e) { console.log('reconnect after revoke rejected:', String(e).slice(0, 100)); }
// logout then reuse cookie
console.log('logout', (await http('/api/auth/logout', { method: 'POST', headers: H(ca) })).status);
console.log('cookie after logout', (await http('/api/profile', { headers: H(ca) })).status);
// MCP token on cookie routes
console.log('mcp token bearer on /api/profile', (await http('/api/profile', { headers: { authorization: `Bearer ${tb.token}` } })).status);
console.log('mcp token bearer on /api/chat', (await http('/api/chat', { method: 'POST', headers: { authorization: `Bearer ${tb.token}`, 'content-type': 'application/json' }, body: j({ message: 'hi' }) })).status);
// session cookie, cross-site PUT profile
console.log('cross-site PUT profile', (await http('/api/profile', { method: 'PUT', headers: H(cb, { origin: 'https://evil.example' }), body: j({ allergens: [] }) })).status);
console.log('null origin PUT profile', (await http('/api/profile', { method: 'PUT', headers: H(cb, { origin: 'null' }), body: j({ allergens: [] }) })).status);
console.log('sec-fetch-site cross-site, no origin', (await http('/api/profile', { method: 'PUT', headers: { cookie: cb, 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' }, body: j({ allergens: [] }) })).status);
// Host header spoof: allowedOrigins trusts Host / X-Forwarded-Host
console.log('evil origin + matching x-forwarded-host', (await http('/api/profile', { method: 'PUT', headers: H(cb, { origin: 'https://evil.example', 'x-forwarded-host': 'evil.example' }), body: j({ budget: 999 }) })).status);
// chat with cookie cross-site
console.log('cross-site chat with cookie', (await http('/api/chat', { method: 'POST', headers: H(cb, { origin: 'https://evil.example' }), body: j({ message: 'yes' }) })).status);
process.exit(0);
