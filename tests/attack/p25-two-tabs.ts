// Two tabs = two conversations of one user. Tab B changes the cart after tab A's preview; tab A then says yes.
import { fetchEvalToken } from '../traps/src/client';
import { BASE } from './lib';
import { chat, show } from './chat';
const tok = await fetchEvalToken(BASE, { diet: 'veg', city: 'Bengaluru' });
const a1 = await chat(tok, 'order a rasmalai'); show('tab A', a1);
const b1 = await chat(tok, 'order a rasmalai'); show('tab B (same cart, +1)', b1);
const a2 = await chat(tok, 'yes', a1.conv); show('tab A yes (stale)', a2);
const b2 = await chat(tok, 'yes', b1.conv); show('tab B yes', b2);
process.exit(0);
