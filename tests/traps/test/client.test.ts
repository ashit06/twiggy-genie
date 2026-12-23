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
