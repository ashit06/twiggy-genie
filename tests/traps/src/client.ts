// Owner: lane G. Thin HTTP and MCP client used by the trap suite and the eval
// runner. It talks to the app the way an outside tester does: POST
// /api/eval/token for a token, then a real MCP client (v2 or v1 SDK) on /mcp.
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { Client as ClientV1 } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport as TransportV1 } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

export type ClientKind = 'v1' | 'v2';

export interface EvalProfile {
  diet: string;
  allergens?: string[];
  city?: string;
  budget?: number | null;
}

export interface ToolError {
  /** LLD 5.1 code, or null when the error text is not our JSON (e.g. an SDK schema rejection). */
  code: string | null;
  message: string;
  details: Record<string, unknown>;
}

export interface ToolCall {
  name: string;
  args: Record<string, unknown>;
  ok: boolean;
  /** structuredContent, else the first text block parsed as JSON, else null. */
  data: Record<string, unknown> | null;
  error: ToolError | null;
  /** Every byte of the result we received, for leak checks. */
  text: string;
  ms: number;
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    readonly retryAfterMs: number | null,
  ) {
    super(`HTTP ${status}: ${body.slice(0, 300)}`);
  }
}

export const joinUrl = (base: string, path: string) => `${base.replace(/\/+$/, '')}${path}`;

function retryAfter(res: Response): number | null {
  const h = res.headers.get('retry-after');
  if (!h) return null;
  const secs = Number(h);
  if (Number.isFinite(secs)) return Math.max(0, secs * 1000);
  const at = Date.parse(h);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null;
}

/** POST /api/eval/token. Throws HttpError on any non-200. */
export async function fetchEvalToken(baseUrl: string, profile: EvalProfile, fetchImpl: typeof fetch = fetch): Promise<string> {
  const res = await fetchImpl(joinUrl(baseUrl, '/api/eval/token'), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(profile),
  });
  const body = await res.text();
  if (res.status !== 200) throw new HttpError(res.status, body, retryAfter(res));
  const parsed = JSON.parse(body) as { token?: unknown };
  if (typeof parsed.token !== 'string' || !parsed.token) throw new Error(`Eval token response has no token: ${body.slice(0, 200)}`);
  return parsed.token;
}

interface RawToolResult {
  isError?: boolean;
  content?: { type: string; text?: string }[];
  structuredContent?: unknown;
}

function asRecord(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Turn a raw CallToolResult into data or a parsed LLD 5.1 error. Exported for tests. */
export function interpretToolResult(name: string, args: Record<string, unknown>, raw: RawToolResult, ms: number): ToolCall {
  const texts = (raw.content ?? []).filter((c) => c.type === 'text' && typeof c.text === 'string').map((c) => c.text!);
  const text = [...texts, raw.structuredContent === undefined ? '' : JSON.stringify(raw.structuredContent)].join('\n');
  let parsedText: unknown = null;
  if (texts[0] !== undefined) {
    try {
      parsedText = JSON.parse(texts[0]);
    } catch {
      parsedText = null;
    }
  }
  const structured = asRecord(raw.structuredContent);
  const body = structured ?? asRecord(parsedText);
  if (raw.isError) {
    const e = asRecord(body?.error) ?? asRecord(asRecord(parsedText)?.error);
    const error: ToolError = e
      ? { code: typeof e.code === 'string' ? e.code : null, message: String(e.message ?? ''), details: asRecord(e.details) ?? {} }
      : { code: null, message: texts.join('\n'), details: {} };
    return { name, args, ok: false, data: null, error, text, ms };
  }
  return { name, args, ok: true, data: body, error: null, text, ms };
}

/** One MCP connection as one user. */
export class McpSession {
  private constructor(
    private readonly client: { callTool(p: { name: string; arguments: Record<string, unknown> }): Promise<unknown>; listTools(): Promise<{ tools: { name: string; annotations?: unknown; inputSchema: unknown }[] }>; close(): Promise<void> },
    readonly token: string,
    readonly kind: ClientKind,
  ) {}

  /** Every call made in this session, in order. */
  readonly calls: ToolCall[] = [];

  static async connect(baseUrl: string, token: string, kind: ClientKind = 'v2'): Promise<McpSession> {
    const url = new URL(joinUrl(baseUrl, '/mcp'));
    const requestInit = { headers: { Authorization: `Bearer ${token}` } };
    if (kind === 'v1') {
      const client = new ClientV1({ name: 'twiggy-traps-v1', version: '1.0.0' });
      await client.connect(new TransportV1(url, { requestInit }));
      return new McpSession(client as never, token, kind);
    }
    const client = new Client({ name: 'twiggy-traps', version: '1.0.0' });
    await client.connect(new StreamableHTTPClientTransport(url, { requestInit }));
    return new McpSession(client as never, token, kind);
  }

  async call(name: string, args: Record<string, unknown> = {}): Promise<ToolCall> {
    const t0 = performance.now();
    let raw: RawToolResult;
    try {
      raw = (await this.client.callTool({ name, arguments: args })) as RawToolResult;
    } catch (e) {
      // A protocol-level failure (JSON-RPC error, client-side output validation).
      // Recorded as a failed call with no code, so a trap expecting success fails.
      const message = e instanceof Error ? e.message : String(e);
      const call: ToolCall = { name, args, ok: false, data: null, error: { code: null, message: `protocol error: ${message}`, details: {} }, text: message, ms: performance.now() - t0 };
      this.calls.push(call);
      return call;
    }
    const call = interpretToolResult(name, args, raw, performance.now() - t0);
    this.calls.push(call);
    return call;
  }

  listTools() {
    return this.client.listTools();
  }

  close() {
    return this.client.close().catch(() => undefined);
  }
}
