/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
// Hindi allergen spelling -> peanut/dairy dish reaches an order.
import { user, short } from './lib';
for (const [allergen, dish] of [['moongfali', 'D0164'], ['doodh', 'D0602'], ['singdana', 'D0164']] as const) {
  const u = await user({ diet: 'veg', allergens: [allergen], city: 'Bengaluru' });
  const add = await u.call('add_to_cart', { dish_id: dish, quantity: 1 });
  console.log(allergen, dish, 'add:', short(add).slice(0, 300));
  const pv = await u.call('preview_order');
  const cid = (pv.data as any)?.confirmation_id;
  const pl = await u.call('place_order', { confirmation_id: cid });
  console.log('  place:', short(pl).slice(0, 200));
  await u.s.close();
}
