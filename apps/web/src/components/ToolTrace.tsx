import { MODEL_WAIT_STEP, toolOutcome, waitingStatus, type ToolCall, type ToolOutcome } from '../lib/chat-model';
import { toolLabel } from '../lib/format';
import { AlertIcon, BlockIcon, CheckIcon } from './Icons';

const STEP_CLASS: Record<ToolOutcome, string> = {
  running: 'trace-running',
  ok: 'trace-ok',
  blocked: 'trace-error',
  failed: 'trace-failed',
};

/**
 * G1: a collapsible list of the tool calls behind a reply. Calls a guardrail
 * refused stand out in red and are counted as "blocked"; other failures (not
 * found, empty cart, a reply cut off) are shown as "failed", so the red signal
 * only ever means a rule fired.
 */
export function ToolTrace({ tools, streaming }: { tools: ToolCall[]; streaming: boolean }) {
  if (!tools.length) return null;
  const outcomes = tools.map(toolOutcome);
  const blocked = outcomes.filter((o) => o === 'blocked').length;
  const failed = outcomes.filter((o) => o === 'failed').length;
  const totalMs = tools.reduce((s, t) => s + (t.ms ?? 0), 0);
  return (
    <details className="trace" open={streaming || undefined}>
      <summary>
        <span className="trace-title">
          {streaming ? 'Working' : 'How Genie got here'}: {tools.length} step{tools.length === 1 ? '' : 's'}
        </span>
        {blocked ? <span className="pill pill-danger">{blocked} blocked</span> : null}
        {failed ? <span className="pill">{failed} failed</span> : null}
        {!streaming && totalMs ? <span className="muted small num">{Math.round(totalMs)} ms</span> : null}
      </summary>
      <ol className="trace-list">
        {tools.map((t, i) => {
          const outcome = outcomes[i]!;
          // A wait for the AI model is not a tool: plain words, no code name or raw arguments.
          const isWait = t.name === MODEL_WAIT_STEP;
          return (
            <li key={t.callId} className={`trace-step ${STEP_CLASS[outcome]}`} data-outcome={outcome}>
              <span className="trace-icon" aria-hidden="true">
                {outcome === 'running' ? (
                  <span className="spinner" />
                ) : outcome === 'ok' ? (
                  <CheckIcon width={16} height={16} />
                ) : outcome === 'blocked' ? (
                  <BlockIcon width={16} height={16} />
                ) : (
                  <AlertIcon width={16} height={16} />
                )}
              </span>
              <span className="trace-body">
                <span className="trace-name">
                  {isWait ? (outcome === 'running' ? "Waiting for Genie's AI" : toolLabel(t.name)) : toolLabel(t.name)} {isWait ? null : <code>{t.name}</code>}
                </span>
                {t.summary ? <span className="trace-summary">{t.summary}</span> : null}
                {outcome === 'running' ? <span className="trace-summary">{isWait ? waitingStatus([t]) : 'Running…'}</span> : null}
                {t.restaurants?.length ? (
                  <ul className="trace-restaurants" aria-label="Restaurants in this result">
                    {t.restaurants.map((r) => (
                      <li key={r.id} data-restaurant={r.id}>
                        <span>{r.name}</span>
                        {!r.is_open ? <span className="pill">Closed</span> : null}
                        {r.description_flagged ? (
                          <span className="pill pill-warn" title="This restaurant's own description held instructions, so it is not shown.">
                            Description hidden
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                ) : null}
                {!isWait && Object.keys(t.args).length ? (
                  <span className="trace-args">
                    {Object.entries(t.args)
                      .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
                      .join(' · ')}
                  </span>
                ) : null}
              </span>
              {t.ms !== null ? <span className="trace-ms num">{Math.round(t.ms)} ms</span> : null}
            </li>
          );
        })}
      </ol>
    </details>
  );
}
