import type { Order } from '@twiggy/contracts';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { DietMark, JainBadge } from '../components/DietMark';
import { AlertIcon, ChevronIcon, ClockIcon, PinIcon } from '../components/Icons';
import { Timeline, useOrderWatch } from '../components/OrderTracker';
import { api, ApiError } from '../lib/api';
import { STATUS_LABEL, clockTime, rupees, shortDate } from '../lib/format';
import { useAuth } from '../state/auth';
import { useChat } from '../state/chat';

export function OrdersPage() {
  const { expired } = useAuth();
  const [orders, setOrders] = useState<Order[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api
      .listOrders()
      .then((r) => {
        if (!cancelled) {
          setOrders(r.orders);
          setError(null);
        }
      })
      .catch((e: unknown) => {
        if (cancelled) return;
        if (e instanceof ApiError && e.code === 'UNAUTHORIZED') expired();
        else setError(e instanceof ApiError ? e.message : 'Could not load your orders.');
      });
    return () => {
      cancelled = true;
    };
  }, [attempt, expired]);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Your orders</h1>
          <p>Live status for anything on its way, and everything you've had before.</p>
        </div>
      </div>
      {error ? (
        <div className="notice notice-error" role="alert">
          <AlertIcon />
          <span>
            <strong>Orders didn't load</strong>
            {error}
          </span>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAttempt((n) => n + 1)}>
            Try again
          </button>
        </div>
      ) : orders === null ? (
        <div className="stack" aria-busy="true" aria-label="Loading orders">
          <div className="skeleton" style={{ height: 84 }} />
          <div className="skeleton" style={{ height: 84 }} />
        </div>
      ) : orders.length === 0 ? (
        <div className="card center-state">
          <h2>No orders yet</h2>
          <p>When you confirm an order with Genie it appears here, with live tracking.</p>
          <Link className="btn btn-primary" to="/">
            Start an order
          </Link>
        </div>
      ) : (
        <ul className="order-list">
          {orders.map((o) => {
            const count = o.items.reduce((s, i) => s + i.quantity, 0);
            return (
              <li key={o.id}>
                <Link to={`/orders/${encodeURIComponent(o.id)}`} className="order-row card">
                  <div className="order-row-main">
                    <strong>{o.restaurant.name}</strong>
                    <span className="muted small num">
                      {shortDate(o.placed_at)}, {clockTime(o.placed_at)} · {count} item{count === 1 ? '' : 's'} · {rupees(o.total)}
                    </span>
                    <span className="muted small order-row-items">{o.items.map((i) => `${i.quantity} × ${i.dish_name}`).join(', ')}</span>
                  </div>
                  <span className={`pill ${o.status === 'DELIVERED' ? 'pill-leaf' : o.status === 'CANCELLED' ? 'pill-danger' : 'pill-ink'}`}>{STATUS_LABEL[o.status]}</span>
                  <ChevronIcon className="order-row-chevron" />
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

export function OrderDetailPage() {
  const { id = '' } = useParams();
  const { detail, error, connection } = useOrderWatch(id);
  const { send, state } = useChat();
  const navigate = useNavigate();
  const o = detail?.order;

  return (
    <div className="page">
      <p>
        <Link to="/orders" className="back-link">
          ← All orders
        </Link>
      </p>
      {error ? (
        <div className="notice notice-error" role="alert">
          <AlertIcon />
          <span>{error}</span>
        </div>
      ) : !detail || !o ? (
        <div className="stack" aria-busy="true" aria-label="Loading order">
          <div className="skeleton" style={{ height: 140 }} />
        </div>
      ) : (
        <div className="order-detail">
          <section className="card card-pad stack" aria-labelledby="od-title">
            <div className="row order-detail-head">
              <div>
                <p className="eyebrow">
                  Order <span className="order-id">{o.id}</span>
                </p>
                <h1 id="od-title">{o.restaurant.name}</h1>
              </div>
              <span
                className={`pill ${detail.status === 'DELIVERED' ? 'pill-leaf' : detail.status === 'CANCELLED' ? 'pill-danger' : 'pill-ink'}`}
                aria-live="polite"
                data-testid="order-status"
              >
                {STATUS_LABEL[detail.status]}
              </span>
            </div>
            {detail.status !== 'DELIVERED' && detail.status !== 'CANCELLED' ? (
              <p className="order-eta">
                <ClockIcon /> <strong className="num">~{detail.minutes_remaining} min</strong> to go
                {connection === 'live' ? <span className="live-dot">Live</span> : null}
              </p>
            ) : null}
            <Timeline detail={detail} />
            {detail.can_cancel ? (
              <div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={state.busy}
                  onClick={() => {
                    void send(`Cancel order ${o.id}`, 'chip');
                    navigate('/');
                  }}
                >
                  Ask Genie to cancel
                </button>
                <p className="muted small">Orders can be cancelled until the kitchen starts cooking.</p>
              </div>
            ) : null}
          </section>
          <section className="card card-pad stack" aria-labelledby="od-items">
            <h2 id="od-items">What you ordered</h2>
            <ul className="preview-items">
              {o.items.map((i) => (
                <li key={i.dish_id}>
                  <DietMark type={i.veg_type} compact />
                  <span className="preview-item-name">
                    <span className="qty num">{i.quantity} ×</span> {i.dish_name} {i.jain_friendly ? <JainBadge /> : null}
                  </span>
                  <span className="num">{rupees(i.unit_price * i.quantity)}</span>
                </li>
              ))}
            </ul>
            <dl className="kv">
              <div>
                <dt>Total</dt>
                <dd className="num">{rupees(o.total)}</dd>
              </div>
              <div>
                <dt>Estimated time</dt>
                <dd className="num">
                  {o.eta.total} min ({o.eta.prep} prep + {o.eta.travel} ride)
                </dd>
              </div>
              <div>
                <dt>
                  <PinIcon width={15} height={15} /> Delivery address
                </dt>
                <dd>{o.delivery_address.text}, {o.delivery_address.city}</dd>
              </div>
              <div>
                <dt>Placed</dt>
                <dd className="num">
                  {shortDate(o.placed_at)}, {clockTime(o.placed_at)}
                </dd>
              </div>
            </dl>
          </section>
        </div>
      )}
    </div>
  );
}
