import type { Order, OrderDetailResponse, OrderStatus } from '@twiggy/contracts';
import { useEffect, useState } from 'react';
import { api, ApiError } from '../lib/api';
import { PROGRESS_STATUSES, STATUS_LABEL, clockTime, rupees } from '../lib/format';

/** Live state of one order, pushed over SSE (G3). */
export function useOrderWatch(orderId: string, initial: OrderDetailResponse | null = null) {
  const [detail, setDetail] = useState<OrderDetailResponse | null>(initial);
  const [connection, setConnection] = useState<'connecting' | 'live' | 'reconnecting' | 'polling' | 'ended'>('connecting');
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    api
      .watchOrder(orderId, { onUpdate: setDetail, onConnection: setConnection }, controller.signal)
      .then(() => {
        if (!controller.signal.aborted) setConnection('ended');
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted) setError(e instanceof ApiError ? e.message : 'Lost track of this order.');
      });
    return () => controller.abort();
  }, [orderId]);
  return { detail, connection, error };
}

export function Timeline({ detail }: { detail: OrderDetailResponse }) {
  const cancelled = detail.status === 'CANCELLED';
  const reached = new Map(detail.timeline.map((t) => [t.status, t.at]));
  const currentIndex = PROGRESS_STATUSES.indexOf(detail.status);
  const steps: OrderStatus[] = cancelled ? [...PROGRESS_STATUSES.filter((s) => reached.has(s)), 'CANCELLED'] : PROGRESS_STATUSES;
  return (
    <ol className="timeline" aria-label="Order progress">
      {steps.map((s, i) => {
        const at = reached.get(s);
        const isCurrent = s === detail.status;
        const done = cancelled ? true : i < currentIndex || (s === 'DELIVERED' && isCurrent);
        return (
          <li
            key={s}
            className={`tl-step ${done ? 'tl-done' : ''} ${isCurrent ? 'tl-current' : ''} ${s === 'CANCELLED' ? 'tl-cancelled' : ''}`}
            aria-current={isCurrent ? 'step' : undefined}
          >
            <span className="tl-dot" aria-hidden="true" />
            <span className="tl-label">{STATUS_LABEL[s]}</span>
            <span className="tl-time num">{at ? clockTime(at) : ''}</span>
          </li>
        );
      })}
    </ol>
  );
}

export function OrderSummaryLine({ order }: { order: Order }) {
  const count = order.items.reduce((s, i) => s + i.quantity, 0);
  return (
    <p className="muted small num">
      {count} item{count === 1 ? '' : 's'} · {rupees(order.total)} · to {order.delivery_address.text}
    </p>
  );
}

/** Order card in the chat: follows the order live until it is delivered or cancelled. */
export function OrderTracker({ orderId, order, onCancel }: { orderId: string; order: Order | null; onCancel?: (orderId: string) => void }) {
  const { detail, connection, error } = useOrderWatch(orderId);
  const o = detail?.order ?? order;
  const status = detail?.status ?? o?.status ?? 'PLACED';
  return (
    <section className="order-card" aria-labelledby={`oc-${orderId}`} data-testid="order-card" data-status={status}>
      <header className="order-card-head">
        <div>
          <p className="eyebrow">
            Order <span className="order-id">{orderId}</span>
          </p>
          <h3 id={`oc-${orderId}`}>{o ? o.restaurant.name : 'Your order'}</h3>
        </div>
        <span className={`pill ${status === 'DELIVERED' ? 'pill-leaf' : status === 'CANCELLED' ? 'pill-danger' : 'pill-ink'}`} aria-live="polite">
          {STATUS_LABEL[status]}
        </span>
      </header>
      {o ? <OrderSummaryLine order={o} /> : null}
      {detail ? (
        <>
          {detail.status !== 'DELIVERED' && detail.status !== 'CANCELLED' ? (
            <p className="order-eta">
              <strong className="num">~{detail.minutes_remaining} min</strong> to go
            </p>
          ) : null}
          <Timeline detail={detail} />
          {detail.can_cancel && onCancel ? (
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => onCancel(orderId)}>
              Cancel this order
            </button>
          ) : null}
        </>
      ) : (
        <div className="skeleton" style={{ height: 64 }} aria-label="Loading order status" />
      )}
      {error ? <p className="field-error">{error}</p> : null}
      {connection === 'reconnecting' || connection === 'polling' ? <p className="muted small">Reconnecting to live updates…</p> : null}
    </section>
  );
}
