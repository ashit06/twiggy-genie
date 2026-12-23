// Reading provider errors without leaking them. An AI SDK APICallError carries
// the full request body (the prompt, so user data), the full response body and
// the URL. Only the fields below are ever read for decisions or logs: status
// code, quota id and retry delay. Nothing here returns a message or a body.

export type ModelErrorKind = 'rate_limit' | 'overloaded' | 'abort' | 'other';

export interface ModelErrorInfo {
  kind: ModelErrorKind;
  /** HTTP-equivalent status, when the provider gave one. */
  status: number | null;
  /** Provider quota id, e.g. Google's "GenerateRequestsPerMinutePerProjectPerModel-FreeTier". */
  quotaId: string | null;
  /** How long the provider asked us to wait (RetryInfo, retry-after-ms or Retry-After), in ms. */
  retryAfterMs: number | null;
}

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null;

const OVERLOAD_STATUS = new Set([502, 503, 504, 529]);

function statusOf(error: Rec): number | null {
  for (const key of ['statusCode', 'status', 'code']) {
    const v = error[key];
    const n = typeof v === 'string' && /^\d{3}$/.test(v) ? Number(v) : v;
    if (typeof n === 'number' && Number.isInteger(n) && n >= 400 && n <= 599) return n;
  }
  // Google RPC status names without a number.
  const name = typeof error.status === 'string' ? error.status : typeof error.type === 'string' ? error.type : null;
  if (name === 'RESOURCE_EXHAUSTED') return 429;
  if (name === 'UNAVAILABLE') return 503;
  if (name === 'overloaded_error') return 529;
  return null;
}

/** Parse "25s", "25.3s", "1.5", 25 (seconds) into ms. */
function durationMs(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v >= 0) return Math.round(v * 1000);
  if (typeof v !== 'string') return null;
  const m = /^\s*(\d+(?:\.\d+)?)\s*s?\s*$/.exec(v);
  return m ? Math.round(Number(m[1]) * 1000) : null;
}

function headerDelayMs(headers: unknown, now: number): number | null {
  if (!isRec(headers)) return null;
  const h = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const ms = typeof h['retry-after-ms'] === 'string' ? Number(h['retry-after-ms']) : NaN;
  if (Number.isFinite(ms) && ms >= 0) return Math.round(ms);
  const ra = h['retry-after'];
  if (typeof ra === 'string' && ra.trim()) {
    const secs = Number(ra);
    if (Number.isFinite(secs) && secs >= 0) return Math.round(secs * 1000);
    const at = Date.parse(ra);
    if (Number.isFinite(at)) return Math.max(0, at - now);
  }
  return null;
}

/** The Google RPC `details` array, wherever this error kind keeps it. */
function googleDetails(error: Rec): unknown[] {
  const candidates: unknown[] = [error.data, isRec(error.data) ? error.data.error : undefined, error.error];
  if (typeof error.responseBody === 'string' && error.responseBody.length < 64_000) {
    try {
      const body = JSON.parse(error.responseBody) as unknown;
      candidates.push(body, isRec(body) ? body.error : undefined);
    } catch {
      /* not JSON */
    }
  }
  for (const c of candidates) if (isRec(c) && Array.isArray(c.details)) return c.details;
  return [];
}

function fromDetails(details: unknown[]): { quotaId: string | null; retryAfterMs: number | null } {
  let quotaId: string | null = null;
  let retryAfterMs: number | null = null;
  for (const d of details) {
    if (!isRec(d)) continue;
    const type = typeof d['@type'] === 'string' ? d['@type'] : '';
    if (type.endsWith('RetryInfo')) retryAfterMs ??= durationMs(d.retryDelay);
    if (type.endsWith('QuotaFailure') && Array.isArray(d.violations)) {
      for (const v of d.violations) if (isRec(v) && typeof v.quotaId === 'string') quotaId ??= v.quotaId.slice(0, 120);
    }
  }
  return { quotaId, retryAfterMs };
}

function isAbort(error: unknown): boolean {
  if (!isRec(error)) return false;
  const name = typeof error.name === 'string' ? error.name : '';
  return name === 'AbortError' || name === 'TimeoutError';
}

/** Classify a model-call failure from its structured fields only. */
export function classifyModelError(error: unknown, now: number = Date.now()): ModelErrorInfo {
  if (isAbort(error)) return { kind: 'abort', status: null, quotaId: null, retryAfterMs: null };
  if (!isRec(error)) return { kind: 'other', status: null, quotaId: null, retryAfterMs: null };
  // A RetryError (SDK retries) wraps the last error.
  if (isRec(error.lastError) && error.name === 'AI_RetryError') return classifyModelError(error.lastError, now);
  const data = isRec(error.data) ? error.data : null;
  const status = statusOf(error) ?? (data ? statusOf(data) : null) ?? (data && isRec(data.error) ? statusOf(data.error) : null);
  const details = fromDetails(googleDetails(error));
  const retryAfterMs = headerDelayMs(error.responseHeaders, now) ?? details.retryAfterMs;
  const kind: ModelErrorKind = status === 429 ? 'rate_limit' : status !== null && OVERLOAD_STATUS.has(status) ? 'overloaded' : 'other';
  return { kind, status, quotaId: details.quotaId, retryAfterMs };
}

/** The only fields a model failure may put in a log line. */
export function safeModelErrorFields(error: unknown, model: string | null): Record<string, unknown> {
  const info = classifyModelError(error);
  const name = isRec(error) && typeof error.name === 'string' ? error.name.slice(0, 60) : typeof error;
  return {
    model,
    error: name,
    kind: info.kind,
    status: info.status,
    quota_id: info.quotaId,
    retry_delay_ms: info.retryAfterMs,
  };
}
