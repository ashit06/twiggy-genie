/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
// Unauthenticated eval token with thousands of custom allergens, then time a search and /healthz concurrently.
import { McpSession } from '../traps/src/client';
import { BASE } from './lib';
const n = Number(process.argv[2] ?? 3000);
const allergens = Array.from({ length: n }, (_, i) => 'zq' + i.toString(36));
const body = JSON.stringify({ diet: 'nonveg', allergens, city: 'Bengaluru' });
console.log('body bytes', body.length);
const r = await fetch(BASE + '/api/eval/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body });
const txt = await r.text();
console.log('token status', r.status, txt.slice(0, 200));
if (r.status !== 200) process.exit(0);
const s = await McpSession.connect(BASE, JSON.parse(txt).token);
const p = await s.call('get_profile'); console.log('custom stored', ((p.data as any)?.custom_allergens ?? []).length);
let t0 = performance.now();
const searchP = s.call('search_restaurants', {}).then((x) => console.log('search ms', Math.round(performance.now() - t0), x.ok ? 'ok' : JSON.stringify(x.error).slice(0, 200)));
await new Promise((res) => setTimeout(res, 50));
const h0 = performance.now(); await fetch(BASE + '/healthz'); console.log('healthz during search ms', Math.round(performance.now() - h0));
await searchP;
t0 = performance.now(); const m = await s.call('get_menu', { restaurant_id: 'R001' }); console.log('get_menu ms', Math.round(performance.now() - t0), m.ok);
process.exit(0);
