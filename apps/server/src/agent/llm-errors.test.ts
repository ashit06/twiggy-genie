import { describe, expect, it } from 'vitest';
import { APICallError } from 'ai';
import { classifyModelError, safeModelErrorFields } from './llm-errors';
import { googleBody, quota429 } from './testing';

describe('classifyModelError', () => {
  it('reads status, quota id and RetryInfo from a Google 429', () => {
    expect(classifyModelError(quota429('25.6s'))).toEqual({
      kind: 'rate_limit',
      status: 429,
      quotaId: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier',
      retryAfterMs: 25_600,
    });
  });

  it('reads the body when only responseBody is set, and Retry-After / retry-after-ms headers', () => {
    const fromBody = new APICallError({ message: 'q', url: 'x', requestBodyValues: {}, statusCode: 429, responseBody: JSON.stringify(googleBody('7s')) });
    expect(classifyModelError(fromBody).retryAfterMs).toBe(7000);
    const secs = new APICallError({ message: 'q', url: 'x', requestBodyValues: {}, statusCode: 429, responseHeaders: { 'Retry-After': '12' } });
    expect(classifyModelError(secs)).toMatchObject({ kind: 'rate_limit', retryAfterMs: 12_000, quotaId: null });
    const ms = new APICallError({ message: 'q', url: 'x', requestBodyValues: {}, statusCode: 429, responseHeaders: { 'retry-after-ms': '1500', 'retry-after': '9' } });
    expect(classifyModelError(ms).retryAfterMs).toBe(1500);
    const date = new APICallError({ message: 'q', url: 'x', requestBodyValues: {}, statusCode: 503, responseHeaders: { 'retry-after': new Date(1_000_000 + 4000).toUTCString() } });
    expect(classifyModelError(date, 1_000_000)).toMatchObject({ kind: 'overloaded', status: 503 });
  });

  it('classifies stream errors, RPC status names, overloads, aborts and everything else', () => {
    expect(classifyModelError({ message: 'x', statusCode: 429, data: googleBody('3s').error })).toMatchObject({ kind: 'rate_limit', retryAfterMs: 3000 });
    expect(classifyModelError({ message: 'x', status: 'RESOURCE_EXHAUSTED' }).kind).toBe('rate_limit');
    expect(classifyModelError({ message: 'x', type: 'overloaded_error' })).toMatchObject({ kind: 'overloaded', status: 529 });
    expect(classifyModelError(new APICallError({ message: 'x', url: 'x', requestBodyValues: {}, statusCode: 529 })).kind).toBe('overloaded');
    expect(classifyModelError(new DOMException('aborted', 'AbortError')).kind).toBe('abort');
    expect(classifyModelError(new Error('boom')).kind).toBe('other');
    expect(classifyModelError(new APICallError({ message: 'x', url: 'x', requestBodyValues: {}, statusCode: 400 })).kind).toBe('other');
    expect(classifyModelError('weird').kind).toBe('other');
  });
});

describe('safeModelErrorFields', () => {
  it('holds only model, class, kind, status, quota id and delay: never the prompt, body, URL or message', () => {
    const fields = safeModelErrorFields(quota429('25s'), 'google:gemini-3.5-flash-lite');
    expect(fields).toEqual({
      model: 'google:gemini-3.5-flash-lite',
      error: 'AI_APICallError',
      kind: 'rate_limit',
      status: 429,
      quota_id: 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier',
      retry_delay_ms: 25_000,
    });
    const text = JSON.stringify(fields);
    expect(text).not.toMatch(/SECRET|peanut|exceeded|googleapis|billing/i);
  });
});
