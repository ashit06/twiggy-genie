import { Suspense, lazy } from 'react';
import type MarkdownRendererModule from './MarkdownRenderer';

// The markdown renderer (react-markdown, rehype-sanitize) loads on demand.
// The chat page starts loading it as soon as it mounts (preloadMarkdown), and
// until it arrives the text shows as plain text with the markdown marks taken
// out, so a first reply never shows raw "**".
let chunk: Promise<{ default: typeof MarkdownRendererModule }> | null = null;
export const preloadMarkdown = () =>
  (chunk ??= import('./MarkdownRenderer').catch((e: unknown) => {
    chunk = null;
    throw e;
  }));
const MarkdownRenderer = lazy(preloadMarkdown);

/** Markdown reduced to readable plain text: emphasis, code and heading marks removed, links kept as their text. */
export function plainMarkdown(text: string): string {
  return text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, '$2')
    .replace(/(^|[^\w*])[*_](?=\S)([^*_\n]*?\S)[*_](?![\w*])/g, '$1$2')
    .replace(/`+([^`]*)`+/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '');
}

export function Markdown({ text }: { text: string }) {
  return (
    <Suspense fallback={<p className="md-plain">{plainMarkdown(text)}</p>}>
      <MarkdownRenderer text={text} />
    </Suspense>
  );
}
