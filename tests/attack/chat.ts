/* eslint-disable -- throwaway attack probes (phase3-attack.md), run with npx tsx */
import { BASE } from './lib';
export async function chat(token: string, message: string, conversation_id?: string, path = '/api/chat', extra: Record<string, unknown> = {}) {
  const res = await fetch(BASE + path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify(path === '/api/chat' ? { message, conversation_id } : { conversation_id, ...extra }) });
  const text = await res.text();
  if (res.status !== 200) return { status: res.status, text, events: [] as any[], reply: '', conv: conversation_id, preview: null as any, order: null as any };
  const events = text.trim().split('\n').map((l) => JSON.parse(l));
  const reply = events.filter((e) => e.type === 'text-delta').map((e) => e.delta).join('');
  const conv = events.find((e) => e.type === 'start')?.conversation_id;
  const previews = events.filter((e) => e.type === 'preview');
  const preview = previews.at(-1) ?? null;
  const order = events.find((e) => e.type === 'order-status') ?? null;
  const tools = events.filter((e) => e.type === 'tool-end').map((e) => `${e.name}${e.ok ? '' : '!' + e.error_code}`);
  const errors = events.filter((e) => e.type === 'error');
  return { status: 200, text, events, reply, conv, preview, order, tools, errors };
}
export function show(label: string, r: Awaited<ReturnType<typeof chat>>) {
  console.log(`> ${label}\n  reply: ${r.reply.slice(0, 400)}\n  tools: ${JSON.stringify((r as any).tools)} preview: ${r.preview ? `${r.preview.stage} ${r.preview.preview.confirmation_id.slice(0, 12)} total ${r.preview.preview.total} items ${JSON.stringify(r.preview.preview.items.map((i: any) => [i.dish_id, i.name, i.quantity, i.allergens]))}` : '-'} order: ${r.order ? r.order.order_id + ' ' + JSON.stringify(r.order.order.items.map((i: any) => [i.dish_name, i.quantity, i.allergens])) : '-'} ${(r as any).errors?.length ? 'errors ' + JSON.stringify((r as any).errors) : ''}${r.status !== 200 ? ' HTTP ' + r.status + ' ' + r.text.slice(0, 200) : ''}`);
}
