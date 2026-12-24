// A stand-in MCP endpoint over the in-memory fakes, so the trap
// suite can run before the MCP module lands /mcp. FAKE: it is not the product's MCP
// server and has no business rules; it only maps tools to service calls the
// way LLD 5 describes. the MCP module owns the real one in apps/server/src/mcp.
import { McpServer, createMcpHandler } from '@modelcontextprotocol/server';
import { TOOLS, toolInputSchema, type DomainError, type Result, type Services, type ToolName } from '@twiggy/contracts';

type Handler = (userId: string, args: never) => Promise<Result<unknown>>;

const HANDLERS = (s: Services): Record<ToolName, Handler> => ({
  search_restaurants: (u, a) => s.catalog.search(u, a),
  get_menu: (u, a) => s.catalog.getMenu(u, a),
  add_to_cart: (u, a) => s.cart.add(u, a),
  update_cart: (u, a) => s.cart.update(u, a),
  view_cart: (u) => s.cart.get(u),
  preview_order: (u) => s.orders.preview(u),
  place_order: (u, a) => s.orders.place(u, a),
  track_order: (u, a) => s.orders.track(u, a),
  cancel_order: (u, a) => s.orders.cancel(u, a),
  get_profile: (u) => s.profile.summary(u),
});

export interface FakeMcpOptions {
  /** Rewrite a successful output before it is sent (used only by the deliberately unsafe fakes). */
  rewriteOutput?: (tool: ToolName, value: unknown) => unknown;
}

const errorResult = (error: DomainError) => ({
  isError: true,
  content: [{ type: 'text' as const, text: JSON.stringify({ error }) }],
});

export function createFakeMcpHandler(services: Services, opts: FakeMcpOptions = {}) {
  const handlers = HANDLERS(services);
  return createMcpHandler(({ authInfo }) => {
    const userId = typeof authInfo?.extra?.userId === 'string' ? authInfo.extra.userId : null;
    const server = new McpServer({ name: 'twiggy-fake-mcp', version: '0.0.0' });
    for (const name of Object.keys(TOOLS) as ToolName[]) {
      const tool = TOOLS[name];
      const rewrite = opts.rewriteOutput;
      server.registerTool(
        name,
        {
          description: `${tool.annotations.title} (FAKE test server over in-memory services).`,
          inputSchema: toolInputSchema(name),
          ...(rewrite ? {} : { outputSchema: tool.output }),
          annotations: tool.annotations,
        },
        async (args: unknown) => {
          if (!userId) return errorResult({ code: 'UNAUTHORIZED', message: 'No user.', details: {}, next_step: null });
          const result = await handlers[name](userId, args as never);
          if (!result.ok) return errorResult(result.error);
          if (rewrite) {
            const value = rewrite(name, result.value);
            return { content: [{ type: 'text' as const, text: JSON.stringify(value) }] };
          }
          const value = tool.output.parse(result.value) as Record<string, unknown>;
          return { content: [{ type: 'text' as const, text: JSON.stringify(value) }], structuredContent: value };
        },
      );
    }
    return server;
  });
}
