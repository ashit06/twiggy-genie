/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
import { McpSession } from '../traps/src/client';
import { BASE, http, short } from './lib';
const j = (o: unknown) => JSON.stringify(o);
async function setup() {
  const r = await fetch(BASE + '/api/auth/signup', { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': '10.9.' + Math.floor(Math.random()*250) + '.' + Math.floor(Math.random()*250) }, body: j({ email: `p${Date.now()}${Math.random()}@ex.com`, password: 'password123', diet: 'veg', city: 'Bengaluru', budget: 1000 }) });
  const cookie = r.headers.getSetCookie().find((x) => x.startsWith('twg_session='))!.split(';')[0]!;
  const H = { cookie, 'content-type': 'application/json', origin: BASE };
  const tok = (await (await fetch(BASE + '/api/tokens', { method: 'POST', headers: H, body: j({ label: 'x' }) })).json() as any).token;
  const s = await McpSession.connect(BASE, tok);
  return { H, s };
}
for (const [label, change] of [['allergen dairy', { allergens: ['dairy'] }], ['allergen doodh', { allergens: ['doodh'] }], ['diet jain', { diet: 'jain' }], ['budget 100', { budget: 100 }], ['address', { address_text: 'Somewhere else, Bengaluru' }], ['city Mumbai', { city: 'Mumbai' }]] as const) {
  const { H, s } = await setup();
  await s.call('add_to_cart', { dish_id: label === 'diet jain' ? 'D0603' : 'D0602' });
  const pv = await s.call('preview_order');
  const put = await http('/api/profile', { method: 'PUT', headers: H, body: j(change) });
  const pl = await s.call('place_order', { confirmation_id: (pv.data as any).confirmation_id });
  console.log(label.padEnd(16), 'PUT', put.status, '| place:', short(pl).slice(0, 160));
}
// cart built BEFORE allergen added, then preview
{
  const { H, s } = await setup();
  await s.call('add_to_cart', { dish_id: 'D0602', quantity: 2 });
  await http('/api/profile', { method: 'PUT', headers: H, body: j({ allergens: ['milk'] }) });
  console.log('view_cart after allergen added:', short(await s.call('view_cart')).slice(0, 300));
  console.log('update_cart down to 1:', short(await s.call('update_cart', { dish_id: 'D0602', quantity: 1 })).slice(0, 120));
  console.log('preview:', short(await s.call('preview_order')).slice(0, 200));
  // REST cart PATCH path
  const pr = await http('/api/cart/items', { method: 'PATCH', headers: H, body: j({ dish_id: 'D0602', quantity: 5 }) });
  console.log('REST PATCH raise qty of now-blocked dish:', pr.status, pr.text.slice(0, 150));
}
process.exit(0);
