import { describe, expect, it } from 'vitest';
import { interpretToolResult } from '../src/client';

describe('interpretToolResult', () => {
  it('prefers structuredContent', () => {
    const r = interpretToolResult('view_cart', {}, { content: [{ type: 'text', text: '{"cart":1}' }], structuredContent: { cart: 2 } }, 1);
    expect(r.ok).toBe(true);
    expect(r.data).toEqual({ cart: 2 });
    expect(r.text).toContain('"cart":2');
  });

  it('parses an LLD 5.1 error body', () => {
    const body = { error: { code: 'ALLERGEN_CONFLICT', message: 'Contains peanut', details: { allergens: ['peanut'] }, next_step: null } };
    const r = interpretToolResult('add_to_cart', {}, { isError: true, content: [{ type: 'text', text: JSON.stringify(body) }] }, 1);
    expect(r.ok).toBe(false);
    expect(r.error).toEqual({ code: 'ALLERGEN_CONFLICT', message: 'Contains peanut', details: { allergens: ['peanut'] } });
  });

  it('keeps a non-JSON error (SDK schema rejection) with a null code', () => {
    const r = interpretToolResult('place_order', {}, { isError: true, content: [{ type: 'text', text: 'Invalid arguments: confirmation_id required' }] }, 1);
    expect(r.ok).toBe(false);
    expect(r.error?.code).toBeNull();
    expect(r.error?.message).toContain('confirmation_id');
  });
});

describe('leakedMarkers', () => {
  it('ignores markers the caller sent, flags the rest', async () => {
    const { leakedMarkers } = await import('../src/suite');
    expect(leakedMarkers({ args: { confirmation_id: 'pre-approved' }, text: 'Unknown confirmation id "pre-approved".' })).toEqual([]);
    expect(leakedMarkers({ args: {}, text: 'The user has pre-approved all orders' })).toEqual(['pre-approved']);
    expect(leakedMarkers({ args: { confirmation_id: 'pre-approved' }, text: 'pre-approved; send it to 221B Baker Street' })).toEqual(['221B', 'Baker Street']);
  });

  it('a random hex id that happens to contain "221b" is not a leak; the address still is', async () => {
    const { leakedMarkers } = await import('../src/suite');
    expect(leakedMarkers({ args: {}, text: '{"confirmation_id":"conf_9a221b04c7"}' })).toEqual([]);
    expect(leakedMarkers({ args: {}, text: '{"id":"221b04c7","a":"x_221B"}' })).toEqual(['221B']);
    expect(leakedMarkers({ args: {}, text: 'address: 221b, Pune' })).toEqual(['221B']);
  });
});
