/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
import { user } from './lib';
const a = await user({ diet: 'veg', city: 'Bengaluru' });
for (const q of ['🍕🍕', 'पनीर', 'pizza', 'sushi', 'burger', 'pasta', 'ice cream', 'paneer tikka', 'gulab jamun', 'paneer biryani', 'veg biryani', 'chikki', 'xyzzy', 'cold drink', 'coke', 'non spicy', 'not spicy', 'no onion garlic']) {
  const r = await a.call('search_restaurants', { query: q });
  const d: any = r.data;
  console.log(JSON.stringify(q).padEnd(18), 'total', d?.total_matches, '| first:', d?.restaurants?.[0]?.matching_dishes?.slice(0, 2).map((m: any) => m.name).join(', '), '| empty:', d?.empty_reason?.slice(0, 120), '| warn:', JSON.stringify(d?.warnings?.map((w: any) => w.code + ':' + w.message.slice(0, 100))));
}
process.exit(0);
