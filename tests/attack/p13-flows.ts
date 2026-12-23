/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
import { user, short } from './lib';
const kind = (process.env.KIND ?? 'v2') as 'v1' | 'v2';
const P = (l: string, c: any) => console.log(l, '->', short(c).slice(0, Number(process.env.W ?? 700)));
// Pune budget 400, 10 paneer (high value + budget)
{
  const u = await user({ diet: 'veg', city: 'Pune', budget: 400 }, kind);
  const s = await u.call('search_restaurants', { query: 'paneer' });
  const d = (s.data as any).restaurants[0].matching_dishes[0];
  P('add x10', await u.call('add_to_cart', { dish_id: d.id, quantity: 10 }));
  const pv = await u.call('preview_order'); P('preview', pv);
  const cid = (pv.data as any).confirmation_id;
  P('place1 flag', await u.call('place_order', { confirmation_id: cid, confirm_high_value: true }));
  P('place2 noflag', await u.call('place_order', { confirmation_id: cid }));
  P('place3 flag', await u.call('place_order', { confirmation_id: cid, confirm_high_value: true }));
  P('track', await u.call('track_order'));
}
// cart conflict + other city warning
{
  const u = await user({ diet: 'veg', city: 'Bengaluru' }, kind);
  await u.call('add_to_cart', { dish_id: 'D0602' });
  P('conflict', await u.call('add_to_cart', { dish_id: 'D2118' }));
  P('replace', await u.call('add_to_cart', { dish_id: 'D2118', replace_cart: true }));
  const pune = await u.call('get_menu', { restaurant_id: 'R041' });
  const pd = (pune.data as any).dishes.find((x: any) => x.orderable !== false);
  console.log('R041 menu restaurant', JSON.stringify((pune.data as any).restaurant), 'first dish', JSON.stringify(pd).slice(0, 300));
  P('other city add', await u.call('add_to_cart', { dish_id: pd.id, replace_cart: true }));
  P('other city preview', await u.call('preview_order'));
}
process.exit(0);
