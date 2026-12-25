import type { TokenInfo } from '@twiggy/contracts';
import { useEffect, useState, type FormEvent } from 'react';
import { AlertIcon, CopyIcon } from '../components/Icons';
import { api, ApiError } from '../lib/api';
import { shortDate } from '../lib/format';
import { useAuth } from '../state/auth';
import { useToast } from '../state/toast';

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function CopyField({ label, value, id, secret = false }: { label: string; value: string; id: string; secret?: boolean }) {
  const toast = useToast();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="copy-row">
        <input id={id} className={`input mono ${secret ? 'secret' : ''}`} value={value} readOnly onFocus={(e) => e.target.select()} />
        <button
          type="button"
          className="btn btn-secondary"
          onClick={async () => {
            const okCopy = await copyText(value);
            if (!okCopy) (document.getElementById(id) as HTMLInputElement | null)?.select();
            toast(okCopy ? `${label} copied` : 'Press Ctrl+C or Cmd+C to copy');
          }}
        >
          <CopyIcon width={18} height={18} /> Copy
        </button>
      </div>
    </div>
  );
}

export function ConnectPage() {
  const { expired } = useAuth();
  const toast = useToast();
  const mcpUrl = `${window.location.origin}/mcp`;
  const [tokens, setTokens] = useState<TokenInfo[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [label, setLabel] = useState('');
  const [created, setCreated] = useState<{ token: string; info: TokenInfo } | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [client, setClient] = useState<'claude-code' | 'cursor' | 'desktop'>('claude-code');

  useEffect(() => {
    let cancelled = false;
    api
      .listTokens()
      .then((r) => {
        if (!cancelled) {
          setTokens(r.tokens.filter((t) => t.kind === 'mcp' && !t.revoked_at));
          setLoadError(null);
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.code === 'UNAUTHORIZED') expired();
        else setLoadError(e instanceof ApiError ? e.message : 'Could not load your tokens.');
      });
    return () => {
      cancelled = true;
    };
  }, [attempt, expired]);

  const create = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setActionError(null);
    try {
      const r = await api.createToken(label.trim() || 'MCP client');
      setCreated(r);
      setTokens((t) => [...(t ?? []), r.info]);
      setLabel('');
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not create a token.');
    } finally {
      setBusy(false);
    }
  };

  const revoke = async (t: TokenInfo) => {
    if (!window.confirm(`Revoke "${t.label ?? 'token'}"? Any assistant using it stops working at once.`)) return;
    setActionError(null);
    try {
      await api.revokeToken(t.id);
      setTokens((list) => (list ?? []).filter((x) => x.id !== t.id));
      if (created?.info.id === t.id) setCreated(null);
      toast('Token revoked');
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Could not revoke the token.');
    }
  };

  const token = created?.token ?? '<your token>';
  const snippets = {
    'claude-code': `claude mcp add --transport http twiggy ${mcpUrl} \\\n  --header "Authorization: Bearer ${token}"`,
    cursor: JSON.stringify({ mcpServers: { twiggy: { url: mcpUrl, headers: { Authorization: `Bearer ${token}` } } } }, null, 2),
    desktop: JSON.stringify(
      // No space after "Authorization:": some clients split arguments on spaces,
      // so the value with the space lives in env. Same as the README.
      {
        mcpServers: {
          twiggy: {
            command: 'npx',
            args: ['-y', 'mcp-remote', mcpUrl, '--header', 'Authorization:${TWIGGY_AUTH}', '--no-oauth'],
            env: { TWIGGY_AUTH: `Bearer ${token}` },
          },
        },
      },
      null,
      2,
    ),
  } as const;

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Connect your assistant</h1>
          <p>
            Order from Claude, Cursor or any MCP client. They use the same tools as Genie, and the same safety checks: every order still needs a preview and your
            yes.
          </p>
        </div>
      </div>

      <div className="stack">
        <section className="card card-pad stack" aria-labelledby="step1">
          <h2 id="step1">
            <span className="step-num">1</span> Server address
          </h2>
          <CopyField label="MCP server URL" value={mcpUrl} id="mcp-url" />
        </section>

        <section className="card card-pad stack" aria-labelledby="step2">
          <h2 id="step2">
            <span className="step-num">2</span> Create a token
          </h2>
          <p className="muted small">A token lets one assistant act for you. Give each assistant its own, so you can revoke one without the others.</p>
          <form className="copy-row" onSubmit={create}>
            <label htmlFor="token-label" className="visually-hidden">
              Token name
            </label>
            <input id="token-label" className="input" placeholder="Name, e.g. Claude on my laptop" value={label} onChange={(e) => setLabel(e.target.value)} maxLength={100} />
            <button type="submit" className="btn btn-primary" disabled={busy}>
              Create token
            </button>
          </form>
          {created ? (
            <div className="token-reveal" data-testid="new-token">
              <CopyField label="Your new token" value={created.token} id="new-token" secret />
              <p className="notice notice-warn small">
                <AlertIcon />
                <span>Copy it now. For your safety it is shown only once; we store a hash, not the token.</span>
              </p>
            </div>
          ) : null}
          {actionError ? (
            <p className="field-error" role="alert">
              {actionError}
            </p>
          ) : null}
        </section>

        <section className="card card-pad stack" aria-labelledby="step3">
          <h2 id="step3">
            <span className="step-num">3</span> Add it to your client
          </h2>
          <div className="segmented" role="group" aria-label="Client">
            <button type="button" aria-pressed={client === 'claude-code'} onClick={() => setClient('claude-code')}>
              Claude Code
            </button>
            <button type="button" aria-pressed={client === 'cursor'} onClick={() => setClient('cursor')}>
              Cursor
            </button>
            <button type="button" aria-pressed={client === 'desktop'} onClick={() => setClient('desktop')}>
              Claude Desktop
            </button>
          </div>
          <pre className="snippet" aria-label="Configuration">
            <code>{snippets[client]}</code>
          </pre>
          <div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={async () => toast((await copyText(snippets[client])) ? 'Configuration copied' : 'Select the text to copy it')}
            >
              <CopyIcon width={16} height={16} /> Copy configuration
            </button>
          </div>
          {!created ? <p className="muted small">Create a token above and it is filled in here.</p> : null}
        </section>

        <section className="card card-pad stack" aria-labelledby="tokens-title">
          <h2 id="tokens-title">Active tokens</h2>
          {loadError ? (
            <div className="row">
              <p className="field-error" role="alert">
                {loadError}
              </p>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAttempt((n) => n + 1)}>
                Try again
              </button>
            </div>
          ) : tokens === null ? (
            <div className="skeleton" style={{ height: 48 }} aria-label="Loading tokens" />
          ) : tokens.length === 0 ? (
            <p className="muted">No tokens yet.</p>
          ) : (
            <ul className="token-list">
              {tokens.map((t) => (
                <li key={t.id}>
                  <div>
                    <strong>{t.label ?? 'MCP client'}</strong>
                    <p className="muted small">
                      Created {shortDate(t.created_at)} · {t.last_used_at ? `last used ${shortDate(t.last_used_at)}` : 'never used'}
                    </p>
                  </div>
                  <button type="button" className="btn btn-ghost btn-sm danger-text" onClick={() => void revoke(t)} aria-label={`Revoke ${t.label ?? 'token'}`}>
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}
