/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
import { McpSession } from '../traps/src/client';
import { BASE } from './lib';
const allergens = Array.from({ length: 2000 }, (_, i) => 'zq' + i.toString(36));
const r = await fetch(BASE + '/api/eval/token', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ diet: 'nonveg', allergens, city: 'Bengaluru' }) });
const { token } = await r.json() as any;
const s = await McpSession.connect(BASE, token);
const t0 = performance.now();
const all = Promise.all(Array.from({ length: 10 }, () => s.call('search_restaurants', {})));
await new Promise((res) => setTimeout(res, 100));
const h0 = performance.now(); const h = await fetch(BASE + '/healthz'); console.log('healthz status', h.status, 'latency ms', Math.round(performance.now() - h0));
await all; console.log('10 searches done in ms', Math.round(performance.now() - t0));
process.exit(0);
