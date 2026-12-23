/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
import { user, short } from './lib';
const u = await user({ diet: 'veg', allergens: ['moongfali'], city: 'Bengaluru' });
const s = await u.call('search_restaurants', { query: 'chikki' });
console.log('search warnings', JSON.stringify((s.data as any).warnings), 'first', JSON.stringify((s.data as any).restaurants[0]?.matching_dishes[0]));
const a = await u.call('add_to_cart', { dish_id: 'D0164' });
console.log('add warnings', JSON.stringify((a.data as any).warnings));
const p = await u.call('preview_order');
console.log('preview warnings', JSON.stringify((p.data as any).warnings), '\nmessage', (p.data as any).message);
process.exit(0);
