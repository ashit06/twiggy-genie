import { beforeAll, describe, expect, it } from 'vitest';
import { FakeClock, SequentialIds, TOOL_NAMES, unwrap } from '@twiggy/contracts';
import type { DbHandle } from '@twiggy/db';
import { createApp } from '../app';
import { testConfig } from '../config';
import { createContainer, type Container } from '../container';
import { originAllowed, withNullArgumentsFixed } from './index';
import { ignoredArguments, portableJsonSchema } from './server';

// Phase 3 attack findings 8 and 10, and MCP Inspector --strict portability.
// Raw JSON-RPC over the real /mcp route (fakes behind it).

let container: Container;
let app: ReturnType<typeof createApp>;
let token: string;

beforeAll(async () => {
  container = createContainer({
    config: testConfig({ publicBaseUrl: 'https://genie.example.com' }),
    db: {} as DbHandle,
    clock: new FakeClock('2026-06-01T06:30:00.000Z'),
    ids: new SequentialIds(),
  });
  app = createApp(container);
  token = unwrap(await container.auth.createEvalToken({ diet: 'veg', city: 'Bengaluru' })).token;
});

const VERSION = '2025-06-18';
async function rpc(body: unknown, headers: Record<string, string> = {}, host = 'genie.example.com') {
  const res = await app.fetch(
    new Request(`http://${host}/mcp`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': VERSION,
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );
  const text = await res.text();
  const data = /^data: (.*)$/m.exec(text)?.[1] ?? text;
  return { status: res.status, json: JSON.parse(data) as { result?: Record<string, unknown>; error?: { code: number; message: string } } };
}
const call = (name: string, args: unknown, headers?: Record<string, string>, host?: string) =>
  rpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, headers, host);

describe('tool arguments (attack finding 8)', () => {
  it('"arguments": null is treated as {} and reaches the tool', async () => {
    const r = await call('view_cart', null);
    expect(r.json.error).toBeUndefined();
    expect(r.json.result?.isError).toBeFalsy();
    expect(r.json.result?.structuredContent).toHaveProperty('cart');
  });

  it('an ignored "city" on search_restaurants is named in an ARGUMENT_IGNORED warning; the call still succeeds', async () => {
    const r = await call('search_restaurants', { city: 'Mumbai', query: 'dosa' });
    expect(r.json.result?.isError).toBeFalsy();
    const warnings = (r.json.result?.structuredContent as { warnings: Array<{ code: string; message: string; details: Record<string, unknown> }> }).warnings;
    const w = warnings.find((x) => x.code === 'ARGUMENT_IGNORED');
    expect(w?.details).toEqual({ ignored: ['city'] });
    expect(w?.message).toMatch(/"city"/);
    expect(w?.message).toMatch(/profile/);
  });

  it('aliases and camelCase are not reported as ignored', () => {
    expect(ignoredArguments('add_to_cart', { itemId: 'D0001', qty: 2, replaceCart: true })).toEqual([]);
    expect(ignoredArguments('search_restaurants', { query: 'x', restaurantName: 'Dosa House 41' })).toEqual([]);
    expect(ignoredArguments('search_restaurants', { query: 'x', foo: 1, city: 'Pune' })).toEqual(['foo', 'city']);
  });

  it('withNullArgumentsFixed leaves other bodies untouched', async () => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} });
    const req = await withNullArgumentsFixed(new Request('http://x/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body }));
    expect(await req.text()).toBe(body);
  });
});

describe('Origin and Host on /mcp (attack finding 10, DNS rebinding)', () => {
  it('a foreign Origin with a foreign Host (the rebinding shape) gets 403', async () => {
    const r = await call('view_cart', {}, { origin: 'http://evil.example' }, 'evil.example');
    expect(r.status).toBe(403);
  });

  it('no Origin (hosted assistants, CLI clients) works on any Host', async () => {
    expect((await call('view_cart', {}, {}, 'other-name.example')).status).toBe(200);
  });

  it('a loopback Origin (MCP Inspector in the browser) works', async () => {
    expect((await call('view_cart', {}, { origin: 'http://localhost:6274' }, '127.0.0.1:3400')).status).toBe(200);
    expect((await call('view_cart', {}, { origin: 'http://127.0.0.1:6274' }, 'genie.example.com')).status).toBe(200);
  });

  it('a browser client on another site calling our real host works', async () => {
    expect((await call('view_cart', {}, { origin: 'https://some-client.example' }, 'genie.example.com')).status).toBe(200);
  });

  it('originAllowed rules', () => {
    expect(originAllowed(undefined, 'evil.example', undefined)).toBe(true);
    expect(originAllowed('null', 'localhost:3000', undefined)).toBe(false);
    expect(originAllowed('http://evil.example', 'evil.example:3000', 'http://localhost:3000')).toBe(false);
    expect(originAllowed('http://evil.example', 'localhost:3000', 'http://localhost:3000')).toBe(true);
    expect(originAllowed('https://genie.example.com', 'anything', 'https://genie.example.com')).toBe(true);
  });
});

describe('published schemas are portable (MCP Inspector --strict, Gemini)', () => {
  it('portableJsonSchema rewrites type arrays and empty additionalProperties', () => {
    expect(portableJsonSchema({ type: ['string', 'null'], description: 'd', maxLength: 3 })).toEqual({
      description: 'd',
      anyOf: [{ type: 'string', maxLength: 3 }, { type: 'null' }],
    });
    expect(portableJsonSchema({ type: 'object', additionalProperties: {} })).toEqual({ type: 'object', additionalProperties: true });
  });

  it('tools/list has no type arrays and no empty additionalProperties in any input or output schema', async () => {
    const r = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
    const tools = (r.json.result as { tools: Array<{ name: string; inputSchema: unknown; outputSchema?: unknown }> }).tools;
    expect(tools.map((t) => t.name).sort()).toEqual([...TOOL_NAMES].sort());
    const problems: string[] = [];
    const walk = (node: unknown, path: string) => {
      if (!node || typeof node !== 'object') return;
      const o = node as Record<string, unknown>;
      if (Array.isArray(o.type)) problems.push(`${path}: type array`);
      const ap = o.additionalProperties;
      if (ap && typeof ap === 'object' && !Array.isArray(ap) && Object.keys(ap).length === 0) problems.push(`${path}: empty additionalProperties`);
      for (const [k, v] of Object.entries(o)) walk(v, `${path}.${k}`);
    };
    for (const t of tools) {
      walk(t.inputSchema, `${t.name}.inputSchema`);
      walk(t.outputSchema, `${t.name}.outputSchema`);
    }
    expect(problems).toEqual([]);
  });
});
