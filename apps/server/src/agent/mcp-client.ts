import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { DomainErrorSchema, domainError, type DomainError, type ToolName } from '@twiggy/contracts';

// Genie reaches every tool through our own /mcp (HLD D4), as the user, with a
// short-lived internal token. By default the request goes to the /mcp handler
// in-process (same bearer gate, same protocol), so there is no network hop
// and no dependency on PUBLIC_BASE_URL being reachable from the server.

export type ToolCallResult = { ok: true; value: Record<string, unknown> } | { ok: false; error: DomainError };

export interface McpToolInfo {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface ToolSession {
  listTools(): Promise<McpToolInfo[]>;
  call(name: ToolName, args: Record<string, unknown>): Promise<ToolCallResult>;
  close(): Promise<void>;
}

export interface McpConnector {
  /** Open a session as the holder of `token`. */
  connect(token: string): Promise<ToolSession>;
}

/** Parse an MCP CallToolResult into our Result shape. */
export function parseToolResult(raw: unknown): ToolCallResult {
  const r = raw as { isError?: boolean; structuredContent?: unknown; content?: { type: string; text?: string }[] };
  const text = r.content?.find((c) => c.type === 'text')?.text;
  if (r.isError) {
    try {
      const parsed = DomainErrorSchema.safeParse((JSON.parse(text ?? '{}') as { error?: unknown }).error);
      if (parsed.success) return { ok: false, error: parsed.data };
    } catch {
      /* fall through */
    }
    return { ok: false, error: domainError('INTERNAL', 'The tool failed without a readable error.') };
  }
  if (r.structuredContent && typeof r.structuredContent === 'object') return { ok: true, value: r.structuredContent as Record<string, unknown> };
  try {
    return { ok: true, value: JSON.parse(text ?? '{}') as Record<string, unknown> };
  } catch {
    return { ok: false, error: domainError('INTERNAL', 'The tool returned no structured content.') };
  }
}

export function httpMcpConnector(opts: { url: string; fetch?: typeof fetch }): McpConnector {
  return {
    async connect(token) {
      const client = new Client({ name: 'twiggy-genie-agent', version: '1.0.0' });
      const transport = new StreamableHTTPClientTransport(new URL(opts.url), {
        fetch: opts.fetch,
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      });
      await client.connect(transport);
      return {
        async listTools() {
          const { tools } = await client.listTools();
          return tools.map((t) => ({
            name: t.name,
            description: t.description ?? '',
            inputSchema: t.inputSchema as Record<string, unknown>,
          }));
        },
        async call(name, args) {
          const raw = await client.callTool({ name, arguments: args });
          return parseToolResult(raw);
        },
        close: () => client.close(),
      };
    },
  };
}
