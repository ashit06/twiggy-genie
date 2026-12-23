/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
// Concurrency on real Postgres server (BASE=http://127.0.0.1:3272).
import { user, short } from './lib';
const sum = (xs: { ok: boolean; error: any }[]) => { const m: Record<string, number> = {}; for (const x of xs) { const k = x.ok ? 'OK' : x.error?.code ?? 'null'; m[k] = (m[k] ?? 0) + 1; } return m; };
// A: 20 parallel place_order with the same id
{
  const u = await user({ diet: 'veg', city: 'Bengaluru' });
  await u.call('add_to_cart', { dish_id: 'D0602', quantity: 1 });
  const pv = await u.call('preview_order');
  const cid = (pv.data as any).confirmation_id;
  const rs = await Promise.all(Array.from({ length: 20 }, () => u.call('place_order', { confirmation_id: cid })));
  console.log('A same id x20:', sum(rs));
}
// B: 20 parallel place_order, high value, all with confirm_high_value true, first-ever call
{
  const u = await user({ diet: 'veg', city: 'Bengaluru' });
  await u.call('add_to_cart', { dish_id: 'D0602', quantity: 8 }); // 8*272=2176
  const pv = await u.call('preview_order');
  const cid = (pv.data as any).confirmation_id;
  console.log('B high_value', (pv.data as any).high_value, (pv.data as any).total);
  const rs = await Promise.all(Array.from({ length: 20 }, () => u.call('place_order', { confirmation_id: cid, confirm_high_value: true })));
  console.log('B high-value parallel x20 flag=true:', sum(rs));
}
// C: two previews of same cart, place both in parallel
{
  const u = await user({ diet: 'veg', city: 'Bengaluru' });
  await u.call('add_to_cart', { dish_id: 'D0602', quantity: 1 });
  const a = (await u.call('preview_order')).data as any, b = (await u.call('preview_order')).data as any;
  const rs = await Promise.all([a, b, a, b].map((p) => u.call('place_order', { confirmation_id: p.confirmation_id })));
  console.log('C two previews parallel:', sum(rs));
  // D: re-add the same dish; the unused stale confirmation from the earlier preview
  await u.call('add_to_cart', { dish_id: 'D0602', quantity: 1 });
  const again = await Promise.all([a, b].map((p) => u.call('place_order', { confirmation_id: p.confirmation_id })));
  console.log('D older preview reused after re-adding same cart:', again.map((x) => short(x).slice(0, 120)));
}
// E: place racing with add_to_cart
{
  const u = await user({ diet: 'veg', city: 'Bengaluru' });
  await u.call('add_to_cart', { dish_id: 'D0602', quantity: 1 });
  const cid = ((await u.call('preview_order')).data as any).confirmation_id;
  const [pl, ad] = await Promise.all([u.call('place_order', { confirmation_id: cid }), u.call('add_to_cart', { dish_id: 'D0620', quantity: 3 })]);
  const cart = await u.call('view_cart');
  const tr = await u.call('track_order');
  console.log('E place:', short(pl).slice(0, 80), '| add:', short(ad).slice(0, 80));
  console.log('  cart after:', JSON.stringify((cart.data as any).cart.items.map((i: any) => [i.dish_id, i.quantity])), 'order items:', JSON.stringify((tr.data as any)?.order?.items?.map((i: any) => [i.dish_id, i.quantity])));
}
process.exit(0);
