import { Suspense, lazy } from 'react';

// The markdown renderer (react-markdown, rehype-sanitize) loads on demand. Until
// it arrives the text shows as plain text, which is always safe.
const MarkdownRenderer = lazy(() => import('./MarkdownRenderer'));

export function Markdown({ text }: { text: string }) {
  return (
    <Suspense fallback={<p>{text}</p>}>
      <MarkdownRenderer text={text} />
    </Suspense>
  );
}
