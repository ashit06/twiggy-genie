import type { ToolCall } from '../lib/chat-model';
import { toolLabel } from '../lib/format';
import { BlockIcon, CheckIcon } from './Icons';

/** G1: a collapsible list of the tool calls behind a reply. Blocked calls stand out, so the guardrails are visible. */
export function ToolTrace({ tools, streaming }: { tools: ToolCall[]; streaming: boolean }) {
  if (!tools.length) return null;
  const blocked = tools.filter((t) => t.state === 'error').length;
  const totalMs = tools.reduce((s, t) => s + (t.ms ?? 0), 0);
  return (
    <details className="trace" open={streaming || undefined}>
      <summary>
        <span className="trace-title">
          {streaming ? 'Working' : 'How Genie got here'}: {tools.length} step{tools.length === 1 ? '' : 's'}
        </span>
        {blocked ? <span className="pill pill-danger">{blocked} blocked</span> : null}
        {!streaming && totalMs ? <span className="muted small num">{Math.round(totalMs)} ms</span> : null}
      </summary>
      <ol className="trace-list">
        {tools.map((t) => (
          <li key={t.callId} className={`trace-step trace-${t.state}`}>
            <span className="trace-icon" aria-hidden="true">
              {t.state === 'running' ? <span className="spinner" /> : t.state === 'ok' ? <CheckIcon width={16} height={16} /> : <BlockIcon width={16} height={16} />}
            </span>
            <span className="trace-body">
              <span className="trace-name">
                {toolLabel(t.name)} <code>{t.name}</code>
              </span>
              {t.summary ? <span className="trace-summary">{t.summary}</span> : null}
              {t.state === 'running' ? <span className="trace-summary">Running…</span> : null}
              {Object.keys(t.args).length ? (
                <span className="trace-args">
                  {Object.entries(t.args)
                    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
                    .join(' · ')}
                </span>
              ) : null}
            </span>
            {t.ms !== null ? <span className="trace-ms num">{Math.round(t.ms)} ms</span> : null}
          </li>
        ))}
      </ol>
    </details>
  );
}
