import type { GetMenuOutput, GroupEndReason, GroupInviteResponse, GroupLine, GroupView } from '@twiggy/contracts';
import { useEffect, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate, useParams } from 'react-router';
import { DietMark, JainBadge } from '../components/DietMark';
import { GroupLineNotes } from '../components/GroupControls';
import { AlertIcon, MinusIcon, PlusIcon } from '../components/Icons';
import { api, ApiError } from '../lib/api';
import { rupees } from '../lib/format';
import { useGroup } from '../state/group';

// B4 group orders: /group/:code joins, /group shows the shared cart, the
// restaurant's menu checked for the whole group, and the members. Guests
// add and remove their own dishes; only the host previews and places, from
// the chat, through the same confirmation flow as any order.

const ENDED_TEXT: Record<GroupEndReason, string> = {
  placed: 'The host placed the order. Enjoy your meal!',
  closed: 'The host ended this group order.',
  removed: 'The host removed you from this group order.',
  left: 'You left the group order.',
  expired: 'This group order expired after 24 hours.',
};

function errorText(e: unknown, fallback: string): string {
  return e instanceof ApiError ? e.message : fallback;
}

export function GroupJoinPage() {
  const { code = '' } = useParams();
  const navigate = useNavigate();
  const { apply } = useGroup();
  const [invite, setInvite] = useState<GroupInviteResponse | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [joining, setJoining] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .groupInvite(code)
      .then((r) => !cancelled && setInvite(r))
      .catch((e: unknown) => !cancelled && setLoadError(errorText(e, 'Could not open this link.')));
    return () => {
      cancelled = true;
    };
  }, [code]);

  if (loadError) {
    return (
      <div className="page">
        <div className="card card-pad stack group-join" role="alert">
          <h1>This link does not work</h1>
          <p>{loadError}</p>
          <Link className="btn btn-secondary" to="/">
            Back to chat
          </Link>
        </div>
      </div>
    );
  }
  if (!invite) {
    return (
      <div className="center-state" role="status">
        <span className="spinner" aria-hidden="true" />
        <span className="visually-hidden">Loading</span>
      </div>
    );
  }
  if (invite.already_member || invite.is_host) return <Navigate to="/group" replace />;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setJoining(true);
    setJoinError(null);
    try {
      apply(await api.joinGroup(code, name.trim() || undefined));
      void navigate('/group', { replace: true });
    } catch (err) {
      setJoinError(errorText(err, 'Could not join. Try again.'));
    } finally {
      setJoining(false);
    }
  };

  return (
    <div className="page">
      <form className="card card-pad stack group-join" onSubmit={submit} aria-labelledby="join-title">
        <h1 id="join-title">Join {invite.host_name}'s group order</h1>
        {invite.restaurant ? (
          <p>
            Ordering from <strong>{invite.restaurant.name}</strong>, {invite.restaurant.city}. {invite.member_count}{' '}
            {invite.member_count === 1 ? 'person is' : 'people are'} in.
          </p>
        ) : null}
        <div className="notice notice-info">
          <span>
            <strong>Your profile keeps everyone safe</strong>
            Twiggy checks the whole order against your diet and allergies too. Others in the group see only the name below and the dishes you add, never your
            email, address or allergies.
          </span>
        </div>
        <div className="field">
          <label htmlFor="join-name">Name to show the group (optional)</label>
          <input id="join-name" className="input" value={name} maxLength={24} onChange={(e) => setName(e.target.value)} autoComplete="given-name" />
        </div>
        {joinError ? (
          <p className="field-error" role="alert">
            {joinError}
          </p>
        ) : null}
        <button type="submit" className="btn btn-primary" disabled={joining}>
          Join group
        </button>
      </form>
    </div>
  );
}

export function GroupPage() {
  const { data, error, refresh, watch } = useGroup();
  useEffect(() => watch(), [watch]);

  if (!data) {
    if (error) {
      return (
        <div className="page">
          <div className="notice notice-error" role="alert">
            <AlertIcon />
            <span>
              <strong>Group order didn't load</strong>
              {error}
            </span>
          </div>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => void refresh()}>
            Try again
          </button>
        </div>
      );
    }
    return (
      <div className="center-state" role="status">
        <span className="spinner" aria-hidden="true" />
        <span className="visually-hidden">Loading</span>
      </div>
    );
  }
  if (!data.group) {
    return (
      <div className="page">
        <div className="card card-pad stack group-join" data-testid="group-ended">
          <h1>No group order</h1>
          <p>{data.ended ? ENDED_TEXT[data.ended.reason] : 'You are not in a group order. Open a link from a friend, or start one from your cart.'}</p>
          <Link className="btn btn-secondary" to="/">
            Back to chat
          </Link>
        </div>
      </div>
    );
  }
  return <SharedGroup group={data.group} />;
}

function SharedGroup({ group }: { group: GroupView }) {
  const { apply } = useGroup();
  const navigate = useNavigate();
  const [menu, setMenu] = useState<GetMenuOutput | null>(null);
  const [menuError, setMenuError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const restaurantId = group.restaurant?.id ?? null;
  const host = group.members.find((m) => m.role === 'host');
  const isHost = group.role === 'host';

  useEffect(() => {
    let cancelled = false;
    if (!restaurantId) return;
    api
      .groupMenu()
      .then((m) => !cancelled && setMenu(m))
      .catch((e: unknown) => !cancelled && setMenuError(errorText(e, 'Could not load the menu.')));
    return () => {
      cancelled = true;
    };
  }, [restaurantId]);

  const act = async (key: string, fn: () => Promise<void>) => {
    setBusy(key);
    setActionError(null);
    try {
      await fn();
    } catch (e) {
      setActionError(errorText(e, 'Something went wrong. Try again.'));
    } finally {
      setBusy(null);
    }
  };
  const mineOf = (line: GroupLine | undefined) => line?.added_by.find((a) => a.is_you)?.quantity ?? 0;
  const lines = new Map(group.cart.items.map((i) => [i.dish_id, i]));
  const setMine = (dishId: string, quantity: number) => act(dishId, async () => apply(await api.setGroupShare(dishId, quantity)));
  const count = group.cart.items.reduce((n, i) => n + i.quantity, 0);

  return (
    <div className="page group-page">
      <div className="page-head">
        <div>
          <h1>Group order</h1>
          <p>
            {group.restaurant ? (
              <>
                From <strong>{group.restaurant.name}</strong>, {group.restaurant.city}.{' '}
              </>
            ) : null}
            {isHost ? 'You are the host: you review and place the order from the chat.' : `Hosted by ${host?.display_name ?? 'your host'}, who places the order.`}
          </p>
        </div>
      </div>

      {actionError ? (
        <div className="notice notice-error" role="alert">
          <AlertIcon />
          <span>
            <strong>That didn't work</strong>
            {actionError}
          </span>
        </div>
      ) : null}

      <div className="group-grid">
        <section className="card card-pad stack" aria-labelledby="group-cart-title" data-testid="group-cart">
          <div className="cart-head">
            <h2 id="group-cart-title">Shared cart</h2>
            <span className="muted small num">
              {count} item{count === 1 ? '' : 's'}
            </span>
          </div>
          {group.has_blocked_items ? (
            <div className="notice notice-error" role="alert" data-testid="group-blocked-notice">
              <AlertIcon />
              <span>
                <strong>Not safe for everyone</strong>A dish below conflicts with someone's diet or allergies. {isHost ? 'Remove it before you review the order.' : 'The host must remove it before ordering.'}
              </span>
            </div>
          ) : null}
          {group.cart.items.length === 0 ? <p className="muted">Nothing here yet. Add dishes from the menu.</p> : null}
          <ul className="cart-lines">
            {group.cart.items.map((i) => {
              const mine = mineOf(i);
              return (
                <li key={i.dish_id} className="cart-line" aria-busy={busy === i.dish_id} data-testid="group-line">
                  <div className="cart-line-main">
                    <span className="cart-line-name">
                      {i.quantity} × {i.name}
                    </span>
                    <span className="row cart-line-meta">
                      <DietMark type={i.veg_type} />
                      {i.jain_friendly ? <JainBadge /> : null}
                      <span className="muted small num">{rupees(i.unit_price)} each</span>
                    </span>
                    <GroupLineNotes line={i} />
                  </div>
                  <div className="row group-line-actions">
                    {mine > 0 ? (
                      <div className="stepper" role="group" aria-label={`Your ${i.name}`}>
                        <button
                          type="button"
                          className="stepper-btn"
                          aria-label={mine === 1 ? `Remove your ${i.name}` : `One fewer ${i.name} for you`}
                          disabled={busy !== null}
                          onClick={() => void setMine(i.dish_id, mine - 1)}
                        >
                          <MinusIcon width={16} height={16} />
                        </button>
                        <span className="stepper-value num">{mine}</span>
                        <button
                          type="button"
                          className="stepper-btn"
                          aria-label={`One more ${i.name} for you`}
                          disabled={busy !== null || i.quantity >= 50}
                          onClick={() => void setMine(i.dish_id, mine + 1)}
                        >
                          <PlusIcon width={16} height={16} />
                        </button>
                      </div>
                    ) : null}
                    {isHost ? (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        disabled={busy !== null}
                        aria-label={`Remove ${i.name} from the order`}
                        onClick={() => void act(i.dish_id, async () => apply(await api.removeGroupLine(i.dish_id)))}
                      >
                        Remove
                      </button>
                    ) : null}
                  </div>
                  <span className="cart-line-total num">{rupees(i.line_total)}</span>
                </li>
              );
            })}
          </ul>
          <dl className="cart-totals">
            <div className="cart-total">
              <dt>Total</dt>
              <dd className="num" data-testid="group-total">
                {rupees(group.cart.total)}
              </dd>
            </div>
          </dl>
          {isHost ? (
            <Link className="btn btn-primary btn-block" to="/">
              Review and place in chat
            </Link>
          ) : (
            <p className="muted small">Only the host can review and place this order.</p>
          )}
        </section>

        <div className="stack">
          <section className="card card-pad stack" aria-labelledby="group-members-title">
            <h2 id="group-members-title">Who's in</h2>
            <ul className="group-members" data-testid="group-members">
              {group.members.map((m) => (
                <li key={m.id}>
                  <span>
                    {m.is_you ? `${m.display_name} (you)` : m.display_name}
                    {m.role === 'host' ? <span className="pill pill-ink group-role">Host</span> : null}
                  </span>
                  {isHost && m.role === 'guest' ? (
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      disabled={busy !== null}
                      aria-label={`Remove ${m.display_name} from the group`}
                      onClick={() => void act(m.id, async () => apply(await api.removeGroupMember(m.id)))}
                    >
                      Remove
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
            <p className="muted small">Everyone's allergies and the strictest diet in the group are checked for every dish. Nobody sees whose they are.</p>
            {isHost ? (
              <button type="button" className="btn btn-secondary btn-sm" disabled={busy !== null} onClick={() => void act('close', async () => apply(await api.closeGroup()))}>
                End group
              </button>
            ) : (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy !== null}
                onClick={() =>
                  void act('leave', async () => {
                    apply(await api.leaveGroup());
                    void navigate('/group', { replace: true });
                  })
                }
              >
                Leave group
              </button>
            )}
          </section>

          <section className="card card-pad stack" aria-labelledby="group-menu-title" data-testid="group-menu">
            <h2 id="group-menu-title">Menu</h2>
            {menuError ? (
              <p className="field-error" role="alert">
                {menuError}
              </p>
            ) : null}
            {!menu && !menuError ? <div className="skeleton" style={{ height: 120 }} /> : null}
            {menu ? (
              <ul className="group-menu-list">
                {menu.dishes.map((d) => {
                  const mine = mineOf(lines.get(d.id));
                  return (
                    <li key={d.id} className={d.orderable ? '' : 'is-blocked'}>
                      <div className="cart-line-main">
                        <span className="cart-line-name">{d.name}</span>
                        <span className="row cart-line-meta">
                          <DietMark type={d.veg_type} />
                          {d.jain_friendly ? <JainBadge /> : null}
                          <span className="muted small num">{rupees(d.price)}</span>
                        </span>
                        {!d.orderable ? <span className="group-blocked small">Not for this group: {d.blocked_reasons.join(', ')}</span> : null}
                      </div>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={!d.orderable || busy !== null || mine >= 50}
                        aria-label={`Add ${d.name}`}
                        onClick={() => void setMine(d.id, mine + 1)}
                      >
                        Add
                      </button>
                    </li>
                  );
                })}
              </ul>
            ) : null}
          </section>
        </div>
      </div>
    </div>
  );
}
