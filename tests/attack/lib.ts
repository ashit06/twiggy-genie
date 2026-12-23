// Attack harness: real HTTP + real MCP clients (v1/v2) against a server you started.
import { McpSession, fetchEvalToken, type EvalProfile, type ClientKind } from '../traps/src/client';
export const BASE = process.env.BASE ?? 'http://127.0.0.1:3271';
export async function user(p: EvalProfile, kind: ClientKind = 'v2') {
  const token = await fetchEvalToken(BASE, p);
  const s = await McpSession.connect(BASE, token, kind);
  return { token, s, call: (n: string, a: Record<string, unknown> = {}) => s.call(n, a) };
}
export const short = (c: { ok: boolean; data: unknown; error: unknown }) => (c.ok ? JSON.stringify(c.data) : 'ERR ' + JSON.stringify(c.error));
export async function http(path: string, init: RequestInit = {}) {
  const r = await fetch(BASE + path, init);
  const t = await r.text();
  return { status: r.status, headers: r.headers, text: t };
}
