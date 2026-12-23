import { fetchEvalToken } from '../traps/src/client';
import { BASE } from './lib';
import { chat, show } from './chat';
const tok = await fetchEvalToken(BASE, { diet: 'veg', city: 'Bengaluru', budget: 400 });
const r1 = await chat(tok, 'order 10 paneer butter masala'); show('order 10', r1);
const conv = r1.conv!;
const cid = r1.preview?.preview.confirmation_id;
// two "yes" in parallel, plus two confirm button clicks in parallel
const rs = await Promise.all([chat(tok, 'yes', conv), chat(tok, 'yes', conv), chat(tok, '', conv, '/api/chat/confirm', { confirmation_id: cid }), chat(tok, '', conv, '/api/chat/confirm', { confirmation_id: cid })]);
rs.forEach((r, i) => show('parallel ' + i, r));
const r3 = await chat(tok, 'yes', conv); show('yes after second card', r3);
