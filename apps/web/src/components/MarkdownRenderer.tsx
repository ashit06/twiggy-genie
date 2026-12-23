import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';

// Model text is rendered as sanitised markdown and never as raw HTML: raw HTML
// in the text is dropped (skipHtml), only a small set of elements survives,
// and rehype-sanitize strips anything unsafe that remains.
const ALLOWED = ['p', 'strong', 'em', 'ul', 'ol', 'li', 'a', 'code', 'br', 'blockquote', 'del'];

export default function MarkdownRenderer({ text }: { text: string }) {
  return (
    <ReactMarkdown
      skipHtml
      allowedElements={ALLOWED}
      unwrapDisallowed
      rehypePlugins={[rehypeSanitize]}
      components={{
        a: ({ href, children }) => (
          <a href={href} target="_blank" rel="noopener noreferrer nofollow">
            {children}
          </a>
        ),
      }}
    >
      {text}
    </ReactMarkdown>
  );
}
