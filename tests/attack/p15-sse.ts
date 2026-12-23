/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
import { McpSession } from '../traps/src/client';
import { BASE } from './lib';
const j = (o: unknown) => JSON.stringify(o);
const r = await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.7.7.' + Math.floor(Math.random() * 250) }, body: j({ email: `sse${Date.now()}@ex.com`, password: 'password123', diet: 'veg' }) });
const cookie = r.headers.getSetCookie().find((x) => x.startsWith('twg_session='))!.split(';')[0]!;
const H = { cookie, 'content-type': 'application/json', origin: BASE };
const tok = (await (await fetch(BASE + '/api/tokens', { method: 'POST', headers: H, body: j({ label: 'x' }) })).json() as any).token;
const s = await McpSession.connect(BASE, tok);
await s.call('add_to_cart', { dish_id: 'D0602' });
const pv = await s.call('preview_order');
const pl = await s.call('place_order', { confirmation_id: (pv.data as any).confirmation_id });
const oid = (pl.data as any).order.id;
const t0 = Date.now();
const res = await fetch(`${BASE}/api/orders/${oid}/events`, { headers: { cookie } });
console.log('sse status', res.status, res.headers.get('content-type'));
const reader = res.body!.getReader(); const dec = new TextDecoder(); let buf = '';
let cancelTried = false;
while (true) {
  const { value, done } = await reader.read(); if (done) break;
  buf += dec.decode(value);
  let i; while ((i = buf.indexOf('\n\n')) >= 0) { const ev = buf.slice(0, i); buf = buf.slice(i + 2); const data = ev.split('\n').find((l) => l.startsWith('data:')); if (data) { const d = JSON.parse(data.slice(5)); console.log(((Date.now() - t0) / 1000).toFixed(1) + 's', d.status, 'can_cancel', d.can_cancel, 'remaining', d.minutes_remaining); if (d.status === 'PREPARING' && !cancelTried) { cancelTried = true; const c = await s.call('cancel_order', { order_id: oid }); console.log('   cancel at PREPARING ->', c.ok ? 'OK?!' : c.error?.code); } } else console.log(((Date.now() - t0) / 1000).toFixed(1) + 's', 'comment', ev.slice(0, 30)); }
}
console.log('stream closed after', (Date.now() - t0) / 1000, 's');
process.exit(0);
