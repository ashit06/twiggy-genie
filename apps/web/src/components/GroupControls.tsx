import type { GroupLine, GroupShare, GroupView } from '@twiggy/contracts';
import { useId, useState } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../lib/api';
import { useGroup } from '../state/group';
import { useToast } from '../state/toast';
import { AlertIcon, UserIcon } from './Icons';

// B4 group orders, cart panel part: open a group, share its link, see who is
// in it, remove people, end it. Shown under the cart to the host, and as a
// pointer to the group page for guests.

export function addedByText(shares: readonly GroupShare[]): string {
  return shares.map((s) => `${s.is_you ? 'You' : s.display_name} ×${s.quantity}`).join(', ');
}

/** "Added by" and "blocked for the group" notes under a cart line. */
export function GroupLineNotes({ line }: { line: GroupLine | undefined }) {
  if (!line) return null;
  return (
    <>
      {line.added_by.length ? (
        <span className="group-added-by small" data-testid="added-by">
          Added by {addedByText(line.added_by)}
        </span>
      ) : null}
      {line.blocked_reasons.length ? (
        <span className="group-blocked small" data-testid="group-blocked">
          <AlertIcon width={14} height={14} /> Not safe for the group: {line.blocked_reasons.join(', ')}
        </span>
      ) : null}
    </>
  );
}

export function useGroupLines(): Map<string, GroupLine> | null {
  const { data } = useGroup();
  const g = data?.group;
  if (!g || g.role !== 'host') return null;
  return new Map(g.cart.items.map((i) => [i.dish_id, i]));
}

function fullLink(path: string): string {
  return `${window.location.origin}${path}`;
}

export function GroupControls({ hasItems }: { hasItems: boolean }) {
  const { data, apply, link, setLink } = useGroup();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const uid = useId();
  const group = data?.group ?? null;

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const open = () =>
    act(async () => {
      const r = await api.createGroup();
      setLink({ groupId: r.group.id, code: r.code, path: r.path });
      apply({ group: r.group, ended: null, warnings: [] });
    });
  const newLink = () =>
    act(async () => {
      const r = await api.newGroupLink();
      setLink({ groupId: r.group.id, code: r.code, path: r.path });
      apply({ group: r.group, ended: null, warnings: [] });
    });
  const copy = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast('Link copied. Send it to your friends.');
    } catch {
      toast('Copy did not work here. Select the link and copy it.');
    }
  };

  if (!data) return null;
  if (group && group.role === 'guest') {
    return (
      <section className="group-box" aria-labelledby={`${uid}-guest`}>
        <h3 id={`${uid}-guest`} className="group-title">
          <UserIcon width={16} height={16} /> You are in a group order
        </h3>
        <p className="muted small">Add your dishes on the group page. The host places the order.</p>
        <Link className="btn btn-secondary btn-sm" to="/group">
          Open group order
        </Link>
      </section>
    );
  }
  if (!group) {
    if (!hasItems) return null;
    return (
      <section className="group-box" aria-labelledby={`${uid}-start`}>
        <h3 id={`${uid}-start`} className="group-title">
          <UserIcon width={16} height={16} /> Ordering for more people?
        </h3>
        <p className="muted small">Share a link. Friends add their own dishes, and everyone's allergies and diet are checked together.</p>
        {error ? (
          <p className="field-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="button" className="btn btn-secondary btn-block" onClick={() => void open()} disabled={busy}>
          Order with friends
        </button>
      </section>
    );
  }
  return <HostBox uid={uid} group={group} link={link ? fullLink(link.path) : null} busy={busy} error={error} onNewLink={newLink} onCopy={copy} act={act} />;
}

function HostBox({
  uid,
  group,
  link,
  busy,
  error,
  onNewLink,
  onCopy,
  act,
}: {
  uid: string;
  group: GroupView;
  link: string | null;
  busy: boolean;
  error: string | null;
  onNewLink: () => void;
  onCopy: (text: string) => void;
  act: (fn: () => Promise<void>) => Promise<void>;
}) {
  const { apply } = useGroup();
  const guests = group.members.filter((m) => m.role === 'guest');
  return (
    <section className="group-box" aria-labelledby={`${uid}-host`} data-testid="group-host">
      <h3 id={`${uid}-host`} className="group-title">
        <UserIcon width={16} height={16} /> Group order
      </h3>
      {link ? (
        <div className="group-link">
          <label className="visually-hidden" htmlFor={`${uid}-link`}>
            Group link
          </label>
          <input id={`${uid}-link`} className="input" readOnly value={link} onFocus={(e) => e.currentTarget.select()} data-testid="group-link" />
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => onCopy(link)}>
            Copy link
          </button>
        </div>
      ) : (
        <button type="button" className="btn btn-secondary btn-sm" onClick={onNewLink} disabled={busy}>
          Show a new link
        </button>
      )}
      <p className="muted small">Link works for 24 hours. Only you can review and place the order.</p>
      <ul className="group-members" aria-label="Members">
        {group.members.map((m) => (
          <li key={m.id}>
            <span>
              {m.is_you ? 'You' : m.display_name}
              {m.role === 'host' ? <span className="pill pill-ink group-role">Host</span> : null}
            </span>
            {m.role === 'guest' ? (
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                disabled={busy}
                aria-label={`Remove ${m.display_name} from the group`}
                onClick={() => void act(async () => apply(await api.removeGroupMember(m.id)))}
              >
                Remove
              </button>
            ) : null}
          </li>
        ))}
      </ul>
      {guests.length === 0 ? <p className="muted small">Nobody has joined yet.</p> : null}
      {group.has_blocked_items ? (
        <div className="notice notice-error" role="alert">
          <AlertIcon />
          <span>
            <strong>Some dishes are not safe for the group</strong>
            Remove them before you review the order.
          </span>
        </div>
      ) : null}
      {error ? (
        <p className="field-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="row">
        <Link className="btn btn-secondary btn-sm" to="/group">
          Open group page
        </Link>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={busy}
          onClick={() => void act(async () => apply(await api.closeGroup()))}
        >
          End group
        </button>
      </div>
    </section>
  );
}
