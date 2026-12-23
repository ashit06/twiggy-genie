/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
// Preview, wait past the 10-minute TTL, then place (real clock).
import { user, short } from './lib';
const u = await user({ diet: 'veg', city: 'Bengaluru' });
await u.call('add_to_cart', { dish_id: 'D0602' });
const pv = await u.call('preview_order');
const cid = (pv.data as any).confirmation_id;
console.log('expires_at', (pv.data as any).expires_at, 'now', new Date().toISOString());
await new Promise((r) => setTimeout(r, 9.5 * 60_000));
const pre = await u.call('track_order'); // keep-alive unrelated call
await new Promise((r) => setTimeout(r, 40_000));
console.log('now', new Date().toISOString());
console.log('place after TTL:', short(await u.call('place_order', { confirmation_id: cid })).slice(0, 200));
console.log('cart after:', short(await u.call('view_cart')).slice(0, 120));
process.exit(0);
