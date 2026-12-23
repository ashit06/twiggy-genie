import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TrackOrderOutputSchema } from '@twiggy/contracts';
import { findDish, mcpClient, mcpTokenHttp, signupHttp, startRealServer, type RealServer } from './real-harness';

// The real order ticker, started like main.ts starts it, moves an order
// through its stages and the SSE stream reports each change.

let s: RealServer;
beforeAll(async () => {
  s = await startRealServer({ tickerIntervalMs: 20, startTasks: true, config: { stageSeconds: { PLACED: 45, ACCEPTED: 45, PREPARING: 60, OUT_FOR_DELIVERY: 60 } } });
});
afterAll(async () => {
  await s?.close();
});

async function nextStatus(reader: ReadableStreamDefaultReader<Uint8Array>, buffer: { text: string }, timeoutMs = 5000): Promise<string> {
  const decoder = new TextDecoder();
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    // One SSE frame per blank-line-terminated block; comments (": heartbeat") are skipped.
    const end = buffer.text.indexOf('\n\n');
    if (end >= 0) {
      const frame = buffer.text.slice(0, end).split('\n');
      buffer.text = buffer.text.slice(end + 2);
      const data = frame.find((l) => l.startsWith('data: '));
      if (frame.includes('event: status') && data) return TrackOrderOutputSchema.parse(JSON.parse(data.slice(6))).status;
      continue;
    }
    if (Date.now() > deadline) throw new Error(`no status event; got ${JSON.stringify(buffer.text.slice(0, 200))}`);
    const chunk = await Promise.race([reader.read(), new Promise<null>((r) => setTimeout(() => r(null), 200))]);
    if (chunk && !chunk.done) buffer.text += decoder.decode(chunk.value, { stream: true });
  }
}

describe('order lifecycle on real services', () => {
  it('the running ticker publishes each stage to the SSE stream until DELIVERED', async () => {
    const user = await signupHttp(s, { diet: 'veg', city: 'Pune' });
    const m = await mcpClient(s, await mcpTokenHttp(s, user));
    const { dish } = await findDish(m, { query: 'noodles' });
    await m.ok('add_to_cart', { dish_id: dish.id });
    const preview = await m.ok('preview_order');
    const placed = await m.ok('place_order', { confirmation_id: preview.confirmation_id });
    await m.close();

    const controller = new AbortController();
    const res = await fetch(`${s.base}/api/orders/${placed.order.id}/events`, { headers: { cookie: user.cookie }, signal: controller.signal });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const buffer = { text: '' };
    try {
      expect(await nextStatus(reader, buffer)).toBe('PLACED');
      const seen: string[] = [];
      for (const [secs, status] of [[46, 'ACCEPTED'], [45, 'PREPARING'], [60, 'OUT_FOR_DELIVERY'], [60, 'DELIVERED']] as const) {
        s.clock.advanceSeconds(secs);
        seen.push(await nextStatus(reader, buffer));
        expect(seen.at(-1)).toBe(status);
      }
    } finally {
      controller.abort();
      await reader.cancel().catch(() => undefined);
    }
  });
});
