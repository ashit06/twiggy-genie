import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { Markdown, plainMarkdown } from '../src/components/Markdown';
import { ToolTrace } from '../src/components/ToolTrace';
import type { ToolCall } from '../src/lib/chat-model';

describe('markdown fallback', () => {
  it('shows no raw markdown marks while the renderer chunk loads', () => {
    const html = renderToString(<Markdown text={'How about **Kadai Paneer (Combo)** from __Chaat House 49__? Say *yes* or `no`.'} />);
    expect(html).not.toContain('*');
    expect(html).not.toContain('__');
    expect(html).not.toContain('`');
    expect(html).toContain('How about Kadai Paneer (Combo) from Chaat House 49? Say yes or no.');
  });

  it('keeps link text, drops heading marks, and leaves ordinary text alone', () => {
    expect(plainMarkdown('## Your order\n[track it](https://x.test)')).toBe('Your order\ntrack it');
    expect(plainMarkdown('2 * 3 = 6 and snake_case_name')).toBe('2 * 3 = 6 and snake_case_name');
  });
});

describe('tool trace', () => {
  const tool = (over: Partial<ToolCall>): ToolCall => ({ callId: 'c', name: 'add_to_cart', args: {}, state: 'error', ms: 3, summary: null, errorCode: null, ...over });

  it('counts only guardrail refusals as blocked', () => {
    const html = renderToString(
      <ToolTrace
        streaming={false}
        tools={[
          tool({ callId: 'a', errorCode: 'ALLERGEN_CONFLICT', summary: 'Blocked: contains peanut' }),
          tool({ callId: 'b', errorCode: 'CART_EMPTY', summary: 'Cart is empty' }),
          tool({ callId: 'c', errorCode: null, summary: 'Did not finish' }),
        ]}
      />,
    );
    expect(html).toContain('1<!-- --> blocked');
    expect(html).toContain('2<!-- --> failed');
    expect(html.match(/trace-error/g)).toHaveLength(1);
  });

  it('a dropped stream alone shows no blocked pill', () => {
    const html = renderToString(<ToolTrace streaming={false} tools={[tool({ errorCode: null })]} />);
    expect(html).not.toContain('blocked');
  });
});
