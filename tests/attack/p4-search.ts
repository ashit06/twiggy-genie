/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
import { user } from './lib';
const kind = (process.env.KIND ?? 'v2') as 'v1' | 'v2';
const cases: [any, Record<string, unknown>][] = [
  [{ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 300 }, { query: 'spicy', max_price: 300, max_eta_minutes: 30 }],
  [{ diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 300 }, { query: 'something spicy' }],
  [{ diet: 'veg', city: 'Pune' }, { query: 'paneer biryani' }],
  [{ diet: 'nonveg', city: 'Delhi' }, { query: 'chicken biryani' }],
  [{ diet: 'veg', allergens: ['soy'], city: 'Bengaluru' }, { cuisine: 'Chinese' }],
  [{ diet: 'veg', city: 'Mumbai' }, { query: 'dessert' }],
  [{ diet: 'veg', city: 'Mumbai' }, { query: 'sweets' }],
  [{ diet: 'eggetarian', allergens: ['egg'], city: 'Hyderabad' }, { query: 'fried rice' }],
  [{ diet: 'nonveg', city: 'Bengaluru' }, { query: 'Spice House 7' }],
  [{ diet: 'nonveg', city: 'Bengaluru' }, { query: 'biryani' }],
  [{ diet: 'jain', allergens: ['gluten'], city: 'Bengaluru' }, { query: 'light' }],
  [{ diet: 'nonveg', city: 'Chennai' }, { query: 'fish' }],
  [{ diet: 'veg', city: 'Bengaluru' }, { query: 'dosa', sort: 'price' }],
  [{ diet: 'veg', city: 'Bengaluru' }, { query: 'cheap', max_price: 50 }],
];
for (const [p, args] of cases) {
  const u = await user(p, kind);
  const r = await u.call('search_restaurants', args);
  const d: any = r.data;
  if (!r.ok) { console.log(JSON.stringify(p.city), JSON.stringify(args), 'ERR', JSON.stringify(r.error)); continue; }
  console.log('\n##', p.city, p.diet, JSON.stringify(p.allergens ?? []), JSON.stringify(args), '-> total', d.total_matches, 'empty_reason:', d.empty_reason);
  console.log('   hints', JSON.stringify(d.relaxation_hints), 'warn', JSON.stringify(d.warnings?.map((w: any) => w.code + ':' + w.message)));
  console.log('   name_matches', JSON.stringify(d.name_matches), 'blocked', JSON.stringify(d.blocked_matches?.slice(0, 3)));
  for (const rr of d.restaurants.slice(0, 4)) console.log('   ', rr.id, rr.name, rr.cuisine, 'travel', rr.travel_minutes, '|', rr.matching_dishes.map((m: any) => `${m.id} ${m.name} ₹${m.price} sp${m.spice_level} eta${JSON.stringify(m.eta?.total ?? m.eta)}`).join('; '));
  await u.s.close();
}
