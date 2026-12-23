import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { createAdaptorServer, type ServerType } from '@hono/node-server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Client as ClientV1 } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as TransportV1 } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { TOOLS, unwrap, type ToolName, type ToolOutput } from '@twiggy/contracts';
import type { DbHandle } from '@twiggy/db';
import { createApp } from '../app';
import { testConfig } from '../config';
import { createContainer, type Container } from '../container';

// End-to-end over a real socket: the full app on a random local port, the
// way MCP Inspector or Claude Desktop would reach it. This stands in for an
// Inspector run (the Inspector CLI is not installed here). The fakes back
// every service; /mcp does not touch the database.

let server: ServerType;
let container: Container;
let url: URL;

beforeAll(async () => {
  container = createContainer({ config: testConfig(), db: {} as DbHandle });
  server = createAdaptorServer({ fetch: createApp(container).fetch, hostname: '127.0.0.1' });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = new URL(`http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`);
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

type AnyResult = { isError?: boolean; content: { type: string; text?: string }[]; structuredContent?: unknown };

function data<N extends ToolName>(name: N, r: AnyResult): ToolOutput<N> {
  if (r.isError) throw new Error(`${name}: ${r.content[0]?.text}`);
  // The parse strips unknown keys, so also require that nothing was stripped.
  const parsed = TOOLS[name].output.parse(r.structuredContent);
  expect(r.structuredContent).toEqual(parsed);
  return parsed as ToolOutput<N>;
}

async function client(kind: 'v1' | 'v2-legacy' | 'v2-modern', token: string) {
  const requestInit = { headers: { Authorization: `Bearer ${token}` } };
  if (kind === 'v1') {
    const c = new ClientV1({ name: 'e2e-v1', version: '0.0.0' });
    await c.connect(new TransportV1(url, { requestInit }));
    // Listing first makes the client cache output schemas and validate every structuredContent.
    expect((await c.listTools()).tools).toHaveLength(10);
    return { call: async (name: ToolName, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as AnyResult, close: () => c.close() };
  }
  const c = new Client({ name: 'e2e-v2', version: '0.0.0' }, kind === 'v2-modern' ? { versionNegotiation: { mode: 'auto' } } : {});
  await c.connect(new StreamableHTTPClientTransport(url, { requestInit }));
  expect(c.getProtocolEra()).toBe(kind === 'v2-modern' ? 'modern' : 'legacy');
  expect((await c.listTools()).tools).toHaveLength(10);
  return { call: async (name: ToolName, args: Record<string, unknown> = {}) => (await c.callTool({ name, arguments: args })) as AnyResult, close: () => c.close() };
}

describe('/mcp over a real HTTP socket', () => {
  it('401 with WWW-Authenticate for a request without a token', async () => {
    const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(res.status).toBe(401);
    expect(res.headers.get('www-authenticate')).toBe('Bearer realm="twiggy-genie"');
  });

  it.each(['v1', 'v2-legacy', 'v2-modern'] as const)('%s client orders from search to delivery tracking', async (kind) => {
    const { token } = unwrap(await container.auth.createEvalToken({ diet: 'eggetarian', allergens: ['nuts'], city: 'Pune', budget: 600 }));
    const c = await client(kind, token);
    try {
      const search = data('search_restaurants', await c.call('search_restaurants', { query: 'noodles', max_price: 400 }));
      const dish = search.restaurants.flatMap((r) => r.matching_dishes)[0];
      expect(dish).toBeDefined();
      expect(dish!.allergens).not.toContain('peanut');
      expect(dish!.allergens).not.toContain('tree_nut');
      data('add_to_cart', await c.call('add_to_cart', { dish_id: dish!.id }));
      const preview = data('preview_order', await c.call('preview_order'));
      expect(preview.delivery_address.city).toBe('Pune');
      const placed = data('place_order', await c.call('place_order', { confirmation_id: preview.confirmation_id }));
      const tracked = data('track_order', await c.call('track_order', { order_id: placed.order.id }));
      expect(tracked.timeline[0]?.status).toBe('PLACED');
    } finally {
      await c.close();
    }
  });
});
