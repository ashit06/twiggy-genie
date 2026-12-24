import { describe, expect, it } from 'vitest';
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Client as ClientV1 } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as TransportV1 } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { TOOLS, TOOL_ARG_ALIASES, toolInputSchema } from '@twiggy/contracts';

// Phase 0 check that the contract shapes work with the real SDKs: lenient
// input schemas publish canonical names only and still accept aliases, for
// both the v2 and the v1 client. the MCP module builds the real /mcp in src/mcp.

function handler() {
  const calls: unknown[] = [];
  const h = createMcpHandler(() => {
    const server = new McpServer({ name: 'contract-check', version: '0.0.0' });
    server.registerTool(
      'search_restaurants',
      { description: 'test', inputSchema: toolInputSchema('search_restaurants'), annotations: TOOLS.search_restaurants.annotations },
      async (args) => {
        calls.push(args);
        return { content: [{ type: 'text', text: JSON.stringify(args) }] };
      },
    );
    server.registerTool(
      'add_to_cart',
      { description: 'test', inputSchema: toolInputSchema('add_to_cart'), annotations: TOOLS.add_to_cart.annotations },
      async (args) => {
        calls.push(args);
        return { content: [{ type: 'text', text: JSON.stringify(args) }] };
      },
    );
    return server;
  });
  const fetchImpl = (url: string | URL | Request, init?: RequestInit) => h.fetch(new Request(url, init));
  return { calls, fetchImpl };
}

const URL_ = new URL('http://test.local/mcp');

describe('MCP SDK and contract schemas', () => {
  it('v2 client: tools/list shows canonical names, aliases still work', async () => {
    const { calls, fetchImpl } = handler();
    const client = new Client({ name: 'v2', version: '0.0.0' });
    await client.connect(new StreamableHTTPClientTransport(URL_, { fetch: fetchImpl }));
    const { tools } = await client.listTools();
    const addToCart = tools.find((t) => t.name === 'add_to_cart')!;
    const props = Object.keys((addToCart.inputSchema as { properties: object }).properties);
    expect(props.sort()).toEqual(['dish_id', 'exclude_allergens', 'quantity', 'replace_cart']);
    for (const alias of Object.keys(TOOL_ARG_ALIASES)) expect(props).not.toContain(alias);
    await client.callTool({ name: 'add_to_cart', arguments: { item_id: 'D0001', qty: '2' } });
    expect(calls).toEqual([{ dish_id: 'D0001', quantity: 2, replace_cart: false }]);
    await client.close();
  });

  it('v1 client (1.x SDK) does the same', async () => {
    const { calls, fetchImpl } = handler();
    const client = new ClientV1({ name: 'v1', version: '0.0.0' });
    await client.connect(new TransportV1(URL_, { fetch: fetchImpl }));
    const { tools } = await client.listTools();
    const addToCart = tools.find((t) => t.name === 'add_to_cart')!;
    expect(Object.keys((addToCart.inputSchema as { properties: object }).properties)).not.toContain('dishId');
    await client.callTool({ name: 'add_to_cart', arguments: { dishId: 'D0002' } });
    expect(calls).toEqual([{ dish_id: 'D0002', quantity: 1, replace_cart: false }]);
    await client.close();
  });

  // Out-of-range or mistyped arguments (limit 100, min_spice 3.5,
  // include_closed "yes") come back as an isError tool result the model can
  // read and retry, not a JSON-RPC protocol error, with both client SDKs.
  it.each([
    ['v2', () => new Client({ name: 'v2', version: '0.0.0' }), (f: typeof fetch) => new StreamableHTTPClientTransport(URL_, { fetch: f })],
    ['v1', () => new ClientV1({ name: 'v1', version: '0.0.0' }), (f: typeof fetch) => new TransportV1(URL_, { fetch: f })],
  ] as const)('%s client: schema rejections are recoverable isError results', async (_label, makeClient, makeTransport) => {
    const { calls, fetchImpl } = handler();
    const client = makeClient();
    await client.connect(makeTransport(fetchImpl as typeof fetch));
    for (const [args, field] of [
      [{ limit: 100 }, 'limit'],
      [{ min_spice: 3.5 }, 'min_spice'],
      [{ include_closed: 'yes' }, 'include_closed'],
    ] as const) {
      const result = (await client.callTool({ name: 'search_restaurants', arguments: args })) as {
        isError?: boolean;
        content: { type: string; text?: string }[];
      };
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain(field);
    }
    expect(calls).toEqual([]);
    await client.close();
  });
});
