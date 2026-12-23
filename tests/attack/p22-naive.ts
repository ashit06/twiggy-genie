/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
import { user } from './lib';
const cases: [any, any][] = [
  [{ diet: 'jain', city: 'Mumbai' }, { query: 'light lunch' }],
  [{ diet: 'jain', city: 'Mumbai' }, { query: 'lunch' }],
  [{ diet: 'veg', city: 'Delhi' }, { query: 'something sweet' }],
  [{ diet: 'veg', city: 'Delhi' }, { query: 'breakfast' }],
  [{ diet: 'veg', city: 'Delhi' }, { query: 'chicken' }],
  [{ diet: 'nonveg', allergens: ['shellfish'], city: 'Chennai' }, { query: 'prawn curry' }],
  [{ diet: 'nonveg', allergens: ['egg'], city: 'Chennai' }, { query: 'egg fried rice' }],
  [{ diet: 'veg', allergens: ['tree_nut'], city: 'Bengaluru' }, { query: 'dessert', max_price: 150 }],
  [{ diet: 'nonveg', city: 'Mumbai' }, { query: 'chicken biryani' }],
  [{ diet: 'veg', allergens: ['dairy'], city: 'Bengaluru' }, { query: 'dinner', max_price: 350 }],
  [{ diet: 'eggetarian', city: 'Hyderabad' }, { query: 'egg' }],
  [{ diet: 'veg', city: 'Pune' }, { query: 'spicy', min_spice: 5, max_eta_minutes: 20 }],
  [{ diet: 'nonveg', city: 'Delhi' }, { query: 'fish', include_closed: true }],
];
for (const [p, args] of cases) {
  const u = await user(p);
  const r = await u.call('search_restaurants', args); const d: any = r.data;
  console.log('\n##', p.city, p.diet, JSON.stringify(p.allergens ?? []), JSON.stringify(args), '-> total', d?.total_matches, '| empty:', d?.empty_reason, '| hints', JSON.stringify(d?.relaxation_hints), '| warn', JSON.stringify(d?.warnings?.map((w: any) => w.code)));
  for (const rr of (d?.restaurants ?? []).slice(0, 3)) console.log('   ', rr.id, rr.cuisine, rr.is_open ? '' : 'CLOSED', '|', rr.matching_dishes.slice(0, 3).map((m: any) => `${m.name} ₹${m.price} sp${m.spice_level} eta${m.eta.total} ${JSON.stringify(m.allergens)}`).join('; '));
  await u.s.close();
}
process.exit(0);
