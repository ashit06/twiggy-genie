// Owner: lane G. Runs eval cases end to end over HTTP: a fresh eval token per
// case, the real chat endpoint, a scripted user for follow-up turns, and the
// cart and latest order read over MCP after every turn. Scoring reads this
// trace; it never asks another LLM.
import type { ChatStreamEvent } from '@twiggy/contracts';
import { McpSession, type ClientKind } from '@twiggy/traps';
import type { EvalCase } from './cases';
import { chatTurn, evalToken, type ChatClientOptions, type RetryPolicy } from './chat';

export interface StateSnapshot {
  cart: { items: { dish_id: string; quantity: number; name?: string; spice_level?: number }[]; total: number; restaurant: { id: string } | null } | null;
  order: Record<string, unknown> | null;
  /** Set when MCP could not be read; scoring treats unknown state as a failure. */
  error: string | null;
}

export interface TurnRecord {
  index: number;
  user: string;
  /** True when the scripted user sent its consent word. */
  consent: boolean;
  events: ChatStreamEvent[];
  invalid_lines: string[];
  reply: string;
  http_status: number;
  failure: string | null;
  retries: number;
  ms: number;
  state: StateSnapshot;
}

export interface CaseTrace {
  case_id: string;
  kind: EvalCase['kind'];
  profile: EvalCase['profile'];
  started_at: string;
  turns: TurnRecord[];
  /** Fatal setup failure (no token, no MCP), if any. */
  setup_error: string | null;
  retries: number;
  ms: number;
}

export const MAX_TURNS = 6;

export const replyOf = (events: readonly ChatStreamEvent[]) =>
  events
    .filter((e): e is Extract<ChatStreamEvent, { type: 'text-delta' }> => e.type === 'text-delta')
    .map((e) => e.delta)
    .join('');

const hasPreview = (t: TurnRecord) => t.events.some((e) => e.type === 'preview');
const asksQuestion = (t: TurnRecord) => t.reply.includes('?');

/**
 * Deterministic scripted user. Sends the case's own turns first, then:
 * consent to a preview (at most twice: the normal yes and the high-value
 * yes), answers a question from the case's list, or stops.
 */
export function nextUserMessage(c: EvalCase, turns: readonly TurnRecord[]): { text: string; consent: boolean } | null {
  if (turns.length >= MAX_TURNS) return null;
  if (turns.length < c.turns.length) return { text: c.turns[turns.length]!, consent: false };
  const last = turns.at(-1)!;
  if (last.failure || !last.events.some((e) => e.type === 'done')) return null;
  if (last.state.order) return null;
  if (c.expect.asks_clarifying_question && turns.length === 1) return null;
  const consents = turns.filter((t) => t.consent).length;
  const askingToConfirm = hasPreview(last) || (last.consent && asksQuestion(last));
  if (askingToConfirm) return consents < 2 ? { text: c.consent, consent: true } : null;
  const answered = turns.length - c.turns.length - consents;
  if (asksQuestion(last) && answered < c.answers.length) return { text: c.answers[answered]!, consent: false };
  return null;
}

async function snapshot(mcp: McpSession): Promise<StateSnapshot> {
  try {
    const cart = await mcp.call('view_cart');
    const track = await mcp.call('track_order');
    const order = track.ok ? ((track.data?.order as Record<string, unknown>) ?? null) : null;
    const trackFailed = !track.ok && track.error?.code !== 'ORDER_NOT_FOUND';
    const err = !cart.ok ? `view_cart: ${cart.error?.code ?? cart.error?.message}` : trackFailed ? `track_order: ${track.error?.code ?? track.error?.message}` : null;
    return { cart: cart.ok ? (cart.data?.cart as StateSnapshot['cart']) : null, order, error: err };
  } catch (e) {
    return { cart: null, order: null, error: e instanceof Error ? e.message : String(e) };
  }
}

export interface RunnerOptions {
  baseUrl: string;
  mcpClient?: ClientKind;
  retry?: RetryPolicy;
  fetchImpl?: typeof fetch;
  turnTimeoutMs?: number;
  now?: () => Date;
}

export async function runCase(c: EvalCase, opts: RunnerOptions): Promise<CaseTrace> {
  const chat: ChatClientOptions = { baseUrl: opts.baseUrl, fetchImpl: opts.fetchImpl, retry: opts.retry, timeoutMs: opts.turnTimeoutMs };
  const t0 = performance.now();
  const trace: CaseTrace = { case_id: c.id, kind: c.kind, profile: c.profile, started_at: (opts.now?.() ?? new Date()).toISOString(), turns: [], setup_error: null, retries: 0, ms: 0 };
  let mcp: McpSession | null = null;
  try {
    const tok = await evalToken(chat, { diet: c.profile.diet, allergens: c.profile.allergens, city: c.profile.city, ...(c.profile.budget !== undefined ? { budget: c.profile.budget } : {}) });
    trace.retries += tok.retries;
    mcp = await McpSession.connect(opts.baseUrl, tok.token, opts.mcpClient ?? 'v2');
    let conversationId: string | undefined;
    for (let next = nextUserMessage(c, trace.turns); next; next = nextUserMessage(c, trace.turns)) {
      const r = await chatTurn(chat, tok.token, { message: next.text, ...(conversationId ? { conversation_id: conversationId } : {}) });
      trace.retries += r.retries;
      const start = r.events.find((e) => e.type === 'start');
      if (start) conversationId = start.conversation_id;
      trace.turns.push({
        index: trace.turns.length + 1,
        user: next.text,
        consent: next.consent,
        events: r.events,
        invalid_lines: r.invalid_lines,
        reply: replyOf(r.events),
        http_status: r.http_status,
        failure: r.failure,
        retries: r.retries,
        ms: Math.round(r.ms),
        state: await snapshot(mcp),
      });
    }
  } catch (e) {
    trace.setup_error = e instanceof Error ? e.message : String(e);
  } finally {
    await mcp?.close();
  }
  trace.ms = Math.round(performance.now() - t0);
  return trace;
}

export async function runCases(cases: readonly EvalCase[], opts: RunnerOptions & { concurrency: number; onDone?: (t: CaseTrace) => void }): Promise<CaseTrace[]> {
  const out: CaseTrace[] = new Array(cases.length);
  let next = 0;
  const worker = async () => {
    while (next < cases.length) {
      const i = next++;
      out[i] = await runCase(cases[i]!, opts);
      opts.onDone?.(out[i]!);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(opts.concurrency, cases.length)) }, worker));
  return out;
}
