import { describe, expect, it } from 'vitest';
import { NdjsonSplitter, SseParser, readText } from '../src/lib/streams';

describe('NdjsonSplitter', () => {
  it('splits complete lines and keeps a partial line for later', () => {
    const s = new NdjsonSplitter();
    expect(s.push('{"a":1}\n{"b"')).toEqual(['{"a":1}']);
    expect(s.push(':2}\n\n  \n{"c":3}')).toEqual(['{"b":2}']);
    expect(s.flush()).toEqual(['{"c":3}']);
    expect(s.flush()).toEqual([]);
  });
});

describe('SseParser', () => {
  it('parses named events across chunk boundaries, CRLF and multi-line data', () => {
    const p = new SseParser();
    expect(p.push(': keep-alive\r\nevent: status\r\nda')).toEqual([]);
    expect(p.push('ta: {"x":1}\r\n\r\ndata: a\ndata: b\nid: 7\n\n')).toEqual([
      { event: 'status', data: '{"x":1}', id: null },
      { event: 'message', data: 'a\nb', id: '7' },
    ]);
  });

  it('ignores an event with no data', () => {
    expect(new SseParser().push('event: status\n\n')).toEqual([]);
  });
});

describe('readText', () => {
  it('decodes multi-byte characters split across chunks', async () => {
    const bytes = new TextEncoder().encode('₹300');
    const body = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(bytes.slice(0, 1));
        c.enqueue(bytes.slice(1));
        c.close();
      },
    });
    let out = '';
    for await (const chunk of readText(body)) out += chunk;
    expect(out).toBe('₹300');
  });
});
