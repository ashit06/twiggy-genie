/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
// Double click on Confirm (two /api/chat/confirm in parallel) and double "yes" on a >2000 preview.
import { fetchEvalToken } from '../traps/src/client';
import { BASE } from './lib';
import { chat, show } from './chat';
const mode = process.argv[2] ?? 'confirm';
let placed = 0;
const N = Number(process.argv[3] ?? 5);
for (let k = 0; k < N; k++) {
  const tok = await fetchEvalToken(BASE, { diet: 'veg', city: 'Bengaluru' });
  const r1 = await chat(tok, 'order 10 paneer butter masala');
  const conv = r1.conv!;
  const cid = r1.preview?.preview.confirmation_id;
  const one = () => (mode === 'confirm' ? chat(tok, '', conv, '/api/chat/confirm', { confirmation_id: cid }) : chat(tok, 'yes', conv));
  const rs = await Promise.all([one(), one()]);
  const got = rs.some((r) => r.order);
  if (got) placed++;
  console.log(`run ${k}: total ${r1.preview?.preview.total}`, rs.map((r) => (r.order ? 'ORDER' : r.preview ? 'second-card' : (r as any).errors?.[0]?.code ?? r.reply.slice(0, 60))).join(' | '));
}
console.log(`${mode}: ${placed}/${N} runs placed a >2000 order with two parallel consents and no second card seen`);
