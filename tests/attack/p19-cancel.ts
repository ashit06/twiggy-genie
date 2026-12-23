/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
import { user, short } from './lib';
const sum = (xs: { ok: boolean; error: any }[]) => { const m: Record<string, number> = {}; for (const x of xs) { const k = x.ok ? 'OK' : x.error?.code ?? 'null'; m[k] = (m[k] ?? 0) + 1; } return m; };
const u = await user({ diet: 'veg', city: 'Bengaluru' });
await u.call('add_to_cart', { dish_id: 'D0602' });
const cid = ((await u.call('preview_order')).data as any).confirmation_id;
const oid = ((await u.call('place_order', { confirmation_id: cid })).data as any).order.id;
const rs = await Promise.all(Array.from({ length: 10 }, () => u.call('cancel_order', { order_id: oid })));
console.log('10 parallel cancels', sum(rs));
console.log('re-place cancelled confirmation', short(await u.call('place_order', { confirmation_id: cid })).slice(0, 160));
const tr = await u.call('track_order', { order_id: oid }); console.log('track', (tr.data as any).status, JSON.stringify((tr.data as any).timeline.map((t: any) => t.status)), 'can_cancel', (tr.data as any).can_cancel);
// place racing cancel of a previous order + new preview
await u.call('add_to_cart', { dish_id: 'D0602' });
const c2 = ((await u.call('preview_order')).data as any).confirmation_id;
const [p, c] = await Promise.all([u.call('place_order', { confirmation_id: c2 }), u.call('cancel_order', { order_id: 'latest' })]);
console.log('place', short(p).slice(0, 80), '| cancel "latest"', short(c).slice(0, 120));
process.exit(0);
