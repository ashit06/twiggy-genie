import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAdaptorServer, type ServerType } from '@hono/node-server';
import { CHAT_STREAM_CONTENT_TYPE, ChatStreamEventSchema, type ChatStreamEvent } from '@twiggy/contracts';
import { createApp } from '../app';
import { makeContainer, signup } from './testing';

// /api/chat over a real socket with LLM_PROVIDER=mock: the NDJSON stream
// arrives line by line through @hono/node-server, start first and done last.

let server: ServerType;
let base: string;
const container = makeContainer({ llm: { provider: 'mock', model: null, apiKey: null } });

beforeAll(async () => {
  server = createAdaptorServer({ fetch: createApp(container).fetch, hostname: '127.0.0.1' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function readStream(res: Response): Promise<{ events: ChatStreamEvent[] }> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const events: ChatStreamEvent[] = [];
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl: number;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      events.push(ChatStreamEventSchema.parse(JSON.parse(buffer.slice(0, nl))));
      buffer = buffer.slice(nl + 1);
    }
  }
  expect(buffer).toBe('');
  return { events };
}

describe('POST /api/chat over HTTP', () => {
  it('streams NDJSON events for a full order turn', async () => {
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: u.cookie },
      body: JSON.stringify({ message: 'spicy veg food under 300' }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(CHAT_STREAM_CONTENT_TYPE);
    // A fast in-process turn may arrive in one TCP read, so only the framing is checked here.
    const { events } = await readStream(res);
    expect(events[0]?.type).toBe('start');
    expect(events.at(-1)?.type).toBe('done');
    const types = new Set(events.map((e) => e.type));
    for (const t of ['tool-start', 'tool-end', 'cart', 'preview', 'text-delta', 'usage'] as const) expect(types.has(t), t).toBe(true);
    expect(events.find((e) => e.type === 'usage')).toMatchObject({ model: 'mock' });
  });

  it('401 without a session, JSON error body', async () => {
    const res = await fetch(`${base}/api/chat`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"message":"hi"}' });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('UNAUTHORIZED');
  });
});
