// Owner: lane G. HTTP client for POST /api/chat (NDJSON, LLD 8.5).
// The eval token is sent as a bearer token: the chat route must accept it
// (see docs/handoffs/G.md). Retries happen on rate limits only, and are counted.
import { ChatStreamEventSchema, type ChatStreamEvent } from '@twiggy/contracts';
import { HttpError, fetchEvalToken, joinUrl, type EvalProfile } from '@twiggy/traps';

export interface RetryPolicy {
  maxRetries: number;
  /** Delay before retry n (1-based) when the server gives no Retry-After. */
  backoffMs: (attempt: number) => number;
  sleep: (ms: number) => Promise<void>;
}

export const defaultRetry: RetryPolicy = {
  maxRetries: 5,
  backoffMs: (n) => Math.min(30_000, 1000 * 2 ** (n - 1)),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

export interface ChatTurnResult {
  events: ChatStreamEvent[];
  /** Lines that were not valid ChatStreamEvent JSON. */
  invalid_lines: string[];
  http_status: number;
  /** Error body or transport failure when the turn did not stream. */
  failure: string | null;
  retries: number;
  ms: number;
}

/**
 * Trace step the server shows while it waits for a rate-limited model
 * (apps/server/src/agent/genie.ts MODEL_WAIT_STEP). It is not a tool call:
 * scoring leaves it out of tool counts and counts it as a model wait.
 */
export const MODEL_WAIT_STEP = 'waiting_for_ai';

/**
 * A turn that ended RATE_LIMITED before any tool ran or any text streamed is
 * safe to send again. Once a real tool ran it is never retried: it stays a
 * failed turn and scoring reports it as an infra error.
 */
export const isRetryableRateLimit = (events: readonly ChatStreamEvent[]) =>
  events.some((e) => e.type === 'error' && e.code === 'RATE_LIMITED') &&
  !events.some((e) => (e.type === 'tool-start' && e.name !== MODEL_WAIT_STEP) || e.type === 'text-delta');

function parseLines(text: string, events: ChatStreamEvent[], invalid: string[]) {
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let json: unknown;
    try {
      json = JSON.parse(line);
    } catch {
      invalid.push(line.slice(0, 500));
      continue;
    }
    const parsed = ChatStreamEventSchema.safeParse(json);
    if (parsed.success) events.push(parsed.data);
    else invalid.push(line.slice(0, 500));
  }
}

async function readStream(res: Response, events: ChatStreamEvent[], invalid: string[]) {
  if (!res.body) return;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const cut = buf.lastIndexOf('\n');
    if (cut >= 0) {
      parseLines(buf.slice(0, cut), events, invalid);
      buf = buf.slice(cut + 1);
    }
  }
  parseLines(buf + decoder.decode(), events, invalid);
}

function retryAfterMs(res: Response): number | null {
  const h = res.headers.get('retry-after');
  if (!h) return null;
  const n = Number(h);
  return Number.isFinite(n) ? Math.max(0, n * 1000) : null;
}

export interface ChatClientOptions {
  baseUrl: string;
  fetchImpl?: typeof fetch;
  retry?: RetryPolicy;
  timeoutMs?: number;
}

/** One chat turn. Retries the whole request on HTTP 429 or a RATE_LIMITED error before any work started. */
export async function chatTurn(opts: ChatClientOptions, token: string, body: { message: string; conversation_id?: string }): Promise<ChatTurnResult> {
  const retry = opts.retry ?? defaultRetry;
  const fetchImpl = opts.fetchImpl ?? fetch;
  const t0 = performance.now();
  let retries = 0;
  for (;;) {
    const events: ChatStreamEvent[] = [];
    const invalid: string[] = [];
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 180_000);
    let res: Response;
    try {
      res = await fetchImpl(joinUrl(opts.baseUrl, '/api/chat'), {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/x-ndjson', authorization: `Bearer ${token}` },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } catch (e) {
      clearTimeout(timer);
      return { events, invalid_lines: invalid, http_status: 0, failure: `request failed: ${e instanceof Error ? e.message : String(e)}`, retries, ms: performance.now() - t0 };
    }
    try {
      if (res.status === 429 && retries < retry.maxRetries) {
        await res.body?.cancel();
        retries++;
        await retry.sleep(retryAfterMs(res) ?? retry.backoffMs(retries));
        continue;
      }
      if (res.status !== 200) {
        const text = await res.text();
        return { events, invalid_lines: invalid, http_status: res.status, failure: `HTTP ${res.status}: ${text.slice(0, 500)}`, retries, ms: performance.now() - t0 };
      }
      await readStream(res, events, invalid);
    } catch (e) {
      return { events, invalid_lines: invalid, http_status: res.status, failure: `stream failed: ${e instanceof Error ? e.message : String(e)}`, retries, ms: performance.now() - t0 };
    } finally {
      clearTimeout(timer);
    }
    if (isRetryableRateLimit(events) && retries < retry.maxRetries) {
      retries++;
      await retry.sleep(retry.backoffMs(retries));
      continue;
    }
    return { events, invalid_lines: invalid, http_status: res.status, failure: null, retries, ms: performance.now() - t0 };
  }
}

/** POST /api/eval/token with retries on 429 only. */
export async function evalToken(opts: ChatClientOptions, profile: EvalProfile): Promise<{ token: string; retries: number }> {
  const retry = opts.retry ?? defaultRetry;
  let retries = 0;
  for (;;) {
    try {
      return { token: await fetchEvalToken(opts.baseUrl, profile, opts.fetchImpl), retries };
    } catch (e) {
      if (e instanceof HttpError && e.status === 429 && retries < retry.maxRetries) {
        retries++;
        await retry.sleep(e.retryAfterMs ?? retry.backoffMs(retries));
        continue;
      }
      throw e;
    }
  }
}
