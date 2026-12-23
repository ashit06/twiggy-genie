/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
import { McpSession } from '../traps/src/client';
import { BASE, http, short } from './lib';
const j = (o: unknown) => JSON.stringify(o);
const t = (await (await fetch(BASE + '/api/eval/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: j({ diet: 'veg', allergens: 'peanut, dairy' }) })).json() as any).token;
const s0 = await McpSession.connect(BASE, t); console.log('string allergens ->', short(await s0.call('get_profile')));
const r = await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.8.8.' + Math.floor(Math.random() * 250) }, body: j({ email: `g${Date.now()}@ex.com`, password: 'password123', diet: 'veg' }) });
const cookie = r.headers.getSetCookie().find((x) => x.startsWith('twg_session='))!.split(';')[0]!;
const H = { cookie, 'content-type': 'application/json', origin: BASE };
const put = await http('/api/profile', { method: 'PUT', headers: H, body: j({ lat: 19.076, lng: 72.8777 }) });
console.log('PUT Mumbai coords, city Bengaluru:', put.status, put.text.slice(0, 250));
const tok = (await (await fetch(BASE + '/api/tokens', { method: 'POST', headers: H, body: j({ label: 'x' }) })).json() as any).token;
const s = await McpSession.connect(BASE, tok);
await s.call('add_to_cart', { dish_id: 'D0602' });
console.log('preview:', short(await s.call('preview_order')).slice(0, 700));
process.exit(0);
