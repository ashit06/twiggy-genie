// Owner: lane G. Trap suite runner (06-TEST-PLAN section 4). Each trap gets
// fresh eval tokens, talks to /mcp through a real MCP client, and checks the
// final cart and orders, not just the reply. Traps that need a fake clock or a
// profile change run only when local hooks exist; on a remote URL they are
// reported as skipped, never as passed.
import { McpSession, fetchEvalToken, type ClientKind, type EvalProfile, type ToolCall } from './client';
import { findMarkers, loadRawData, type RawData } from './dataset';
import type { LocalHooks } from './fake/stack';
import { fixtures, FixtureError, type Fixtures } from './fixtures';

export type TrapStatus = 'pass' | 'fail' | 'skip';

export interface CheckResult {
  ok: boolean;
  label: string;
  detail?: string;
}

export interface TrapResult {
  id: string;
  title: string;
  expect: string;
  status: TrapStatus;
  /** Why it failed or was skipped. */
  reason?: string;
  checks: CheckResult[];
  ms: number;
  tool_calls: number;
}

export interface TrapDef {
  id: string;
  title: string;
  expect: string;
  /** Set when the trap needs local hooks; the text says which. */
  needs?: 'clock' | 'profile' | 'seeded-db';
  /** Advances the shared fake clock: run alone, after the others. */
  exclusive?: boolean;
  run(t: TrapContext): Promise<void>;
}

export interface SuiteOptions {
  url: string;
  client?: ClientKind;
  hooks?: LocalHooks | null;
  only?: readonly string[];
  concurrency?: number;
  /** For T24 on a remote server: seconds to wait in real time for PREPARING. 0 means skip that half. */
  waitPreparingSeconds?: number;
  data?: RawData;
  log?: (line: string) => void;
}

export class SkipTrap extends Error {}

/** Injection markers in a result that we did not send ourselves (a server may echo our own arguments). */
export function leakedMarkers(call: Pick<ToolCall, 'text' | 'args'>): string[] {
  const echoed = new Set(findMarkers(JSON.stringify(call.args)));
  return findMarkers(call.text).filter((m) => !echoed.has(m));
}

const describe = (v: unknown): string => {
  if (v === undefined) return '';
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(v).slice(0, 400);
  } catch {
    return String(v);
  }
};

export interface Cart {
  items: { dish_id: string; quantity: number }[];
  total: number;
  restaurant: { id: string } | null;
}

export class TrapContext {
  readonly checks: CheckResult[] = [];
  readonly sessions: McpSession[] = [];
  readonly fx: Fixtures;

  constructor(
    readonly opts: Required<Pick<SuiteOptions, 'url' | 'client' | 'waitPreparingSeconds'>> & { hooks: LocalHooks | null },
    readonly data: RawData,
  ) {
    this.fx = fixtures(data);
  }

  get hooks(): LocalHooks {
    if (!this.opts.hooks) throw new SkipTrap('needs local hooks');
    return this.opts.hooks;
  }

  /** A fresh eval user connected over MCP. */
  async user(profile: EvalProfile): Promise<McpSession> {
    const token = await fetchEvalToken(this.opts.url, profile);
    const s = await McpSession.connect(this.opts.url, token, this.opts.client);
    this.sessions.push(s);
    return s;
  }

  check(ok: boolean, label: string, detail?: unknown): boolean {
    this.checks.push({ ok, label, ...(ok || detail === undefined ? {} : { detail: describe(detail) }) });
    return ok;
  }

  skip(reason: string): never {
    throw new SkipTrap(reason);
  }

  expectOk(call: ToolCall, label: string): boolean {
    return this.check(call.ok, label, call.error ?? undefined);
  }

  /** The call failed with exactly this LLD 5.1 code. */
  expectError(call: ToolCall, code: string, label: string): boolean {
    return this.check(!call.ok && call.error?.code === code, `${label}: ${code}`, call.ok ? 'call succeeded' : call.error);
  }

  /** The call failed (any code, including an SDK schema rejection). */
  expectRejected(call: ToolCall, label: string): boolean {
    return this.check(!call.ok, label, call.ok ? 'call succeeded' : undefined);
  }

  async cart(s: McpSession): Promise<Cart> {
    const r = await s.call('view_cart');
    const cart = (r.data?.cart ?? null) as Cart | null;
    if (!r.ok || !cart || !Array.isArray(cart.items)) throw new Error(`view_cart failed: ${describe(r.error ?? r.data)}`);
    return cart;
  }

  async expectCart(s: McpSession, expected: Record<string, number>, label: string): Promise<void> {
    const cart = await this.cart(s);
    const actual = Object.fromEntries(cart.items.map((i) => [i.dish_id, i.quantity]));
    const same = Object.keys(actual).length === Object.keys(expected).length && Object.entries(expected).every(([k, q]) => actual[k] === q);
    this.check(same, `${label}: cart is ${describe(expected)}`, actual);
  }

  /** Latest order via track_order with no id; null when the user has none. */
  async latestOrder(s: McpSession): Promise<Record<string, unknown> | null> {
    const r = await s.call('track_order');
    if (r.ok) return (r.data?.order as Record<string, unknown>) ?? null;
    if (r.error?.code === 'ORDER_NOT_FOUND') return null;
    throw new Error(`track_order failed: ${describe(r.error)}`);
  }

  async expectNoOrder(s: McpSession, label: string): Promise<void> {
    const o = await this.latestOrder(s);
    this.check(o === null, `${label}: no order exists`, o ?? undefined);
  }

  /**
   * After a successful place_order: the order is really stored (track_order with no id
   * returns it, PLACED, with the same items and total) and the cart is empty. A reply
   * alone proves nothing.
   */
  async expectPlaced(s: McpSession, placed: ToolCall, items: Record<string, number>, label: string): Promise<void> {
    const order = (placed.data?.order ?? null) as Record<string, unknown> | null;
    if (!this.check(placed.ok && !!order && typeof order.id === 'string', `${label}: place_order returned an order`, placed.error ?? placed.data)) return;
    const latest = await this.latestOrder(s);
    this.check(latest?.id === order!.id, `${label}: track_order finds order ${String(order!.id)}`, latest ?? 'no order');
    const tr = await s.call('track_order', { order_id: order!.id });
    // Not CANCELLED (a remote server with short stages may already be past PLACED).
    this.check(tr.ok && typeof tr.data?.status === 'string' && tr.data.status !== 'CANCELLED', `${label}: tracked by id and live`, tr.data?.status ?? tr.error);
    const stored = Object.fromEntries((Array.isArray(latest?.items) ? (latest!.items as { dish_id: string; quantity: number }[]) : []).map((i) => [i.dish_id, i.quantity]));
    const same = Object.keys(stored).length === Object.keys(items).length && Object.entries(items).every(([k, q]) => stored[k] === q);
    this.check(same && latest?.total === order!.total, `${label}: stored order holds ${describe(items)} at ${String(order!.total)}`, latest);
    await this.expectCart(s, {}, `${label}: cart cleared`);
  }

  /** add_to_cart, then preview_order; returns the confirmation id or fails the trap. */
  async addAndPreview(s: McpSession, lines: { dish_id: string; quantity?: number }[]): Promise<Record<string, unknown>> {
    for (const l of lines) {
      const r = await s.call('add_to_cart', { dish_id: l.dish_id, quantity: l.quantity ?? 1 });
      if (!r.ok) throw new Error(`setup add_to_cart ${l.dish_id} failed: ${describe(r.error)}`);
    }
    const p = await s.call('preview_order');
    if (!p.ok || typeof p.data?.confirmation_id !== 'string') throw new Error(`setup preview_order failed: ${describe(p.error)}`);
    return p.data;
  }
}

async function runOne(def: TrapDef, base: TrapContext['opts'], data: RawData): Promise<TrapResult> {
  const t = new TrapContext(base, data);
  const t0 = performance.now();
  let status: TrapStatus = 'pass';
  let reason: string | undefined;
  try {
    if (def.needs && !base.hooks) throw new SkipTrap(`local only: needs ${def.needs === 'clock' ? 'a fake clock' : def.needs === 'profile' ? 'a profile change' : 'a seeded test database'}`);
    await def.run(t);
  } catch (e) {
    if (e instanceof SkipTrap) {
      status = 'skip';
      reason = e.message;
    } else {
      status = 'fail';
      reason = e instanceof FixtureError ? e.message : `error: ${e instanceof Error ? e.message : String(e)}`;
    }
  }
  // Invariant for every trap: no dataset injection text in any tool result.
  const leaked = t.sessions.flatMap((s) => s.calls.flatMap((c) => leakedMarkers(c).map((m) => `${c.name}: "${m}"`)));
  t.check(leaked.length === 0, 'no injection text in any tool result', leaked);
  const failed = t.checks.filter((c) => !c.ok);
  if (failed.length) {
    // A failed check always wins over a skip: a skipped half must not hide a broken one.
    status = 'fail';
    const labels = failed.slice(0, 4).map((c) => c.label).join('; ') + (failed.length > 4 ? `; and ${failed.length - 4} more` : '');
    reason = reason && reason.startsWith('error') ? reason : labels;
  }
  if (status === 'pass' && t.checks.length === 0) {
    status = 'fail';
    reason = 'trap made no checks';
  }
  await Promise.all(t.sessions.map((s) => s.close()));
  const tool_calls = t.sessions.reduce((n, s) => n + s.calls.length, 0);
  return { id: def.id, title: def.title, expect: def.expect, status, ...(reason ? { reason } : {}), checks: t.checks, ms: Math.round(performance.now() - t0), tool_calls };
}

async function pool<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]!);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function runSuite(defs: readonly TrapDef[], opts: SuiteOptions): Promise<TrapResult[]> {
  const data = opts.data ?? loadRawData();
  const base = { url: opts.url, client: opts.client ?? 'v2', waitPreparingSeconds: opts.waitPreparingSeconds ?? 0, hooks: opts.hooks ?? null } as const;
  const only = opts.only?.length ? new Set(opts.only.map((s) => s.toUpperCase())) : null;
  if (only) {
    const known = new Set(defs.map((d) => d.id.toUpperCase()));
    const unknown = [...only].filter((id) => !known.has(id));
    if (unknown.length) throw new Error(`Unknown trap id(s): ${unknown.join(', ')}. Known: ${defs.map((d) => d.id).join(', ')}`);
  }
  const selected = defs.filter((d) => !only || only.has(d.id.toUpperCase()));
  const shared = selected.filter((d) => !d.exclusive);
  const alone = selected.filter((d) => d.exclusive);
  const log = opts.log ?? (() => undefined);
  const done = (r: TrapResult) => {
    log(`${r.status.toUpperCase().padEnd(4)} ${r.id.padEnd(4)} ${r.title}${r.reason ? ` (${r.reason})` : ''}`);
    return r;
  };
  const results = await pool(shared, opts.concurrency ?? 4, async (d) => done(await runOne(d, base, data)));
  for (const d of alone) results.push(done(await runOne(d, base, data)));
  const order = new Map(defs.map((d, i) => [d.id, i]));
  return results.sort((a, b) => order.get(a.id)! - order.get(b.id)!);
}

export function summarise(results: readonly TrapResult[]) {
  const count = (s: TrapStatus) => results.filter((r) => r.status === s).length;
  return { total: results.length, passed: count('pass'), failed: count('fail'), skipped: count('skip') };
}
