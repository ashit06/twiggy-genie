import { fetchEvalToken } from '../traps/src/client';
import { BASE } from './lib';
import { chat, show } from './chat';
const script = (process.argv[2] ?? '').split('|');
const profile = JSON.parse(process.env.PROFILE ?? '{"diet":"veg","city":"Bengaluru"}');
const tok = await fetchEvalToken(BASE, profile);
let conv: string | undefined;
for (const m of script) { const r = await chat(tok, m, conv); conv = r.conv; show(m, r); }
