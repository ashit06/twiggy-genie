/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
import { user, short } from './lib';
const a = await user({ diet: 'veg', city: 'Bengaluru' }, 'v1');
const t = await a.s.listTools();
for (const x of t.tools as any[]) console.log(x.name, JSON.stringify(x.inputSchema).slice(0, 900), '\n  annotations', JSON.stringify(x.annotations), 'outputSchema?', !!x.outputSchema);
console.log(short(await a.call('search_restaurants', { city: 'Mumbai', query: 'dosa' })).slice(0, 300));
console.log(short(await a.call('get_menu', { restaurant: 'R001', max_price: 100 })).slice(0, 300));
process.exit(0);
