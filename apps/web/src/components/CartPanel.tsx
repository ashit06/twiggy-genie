import type { Cart } from '@twiggy/contracts';
import { useState } from 'react';
import { api, ApiError } from '../lib/api';
import { rupees } from '../lib/format';
import { DietMark, JainBadge, Spice } from './DietMark';
import { GroupControls, GroupLineNotes, useGroupLines } from './GroupControls';
import { AlertIcon, ClockIcon, MinusIcon, PlusIcon } from './Icons';

export function CartContents({
  cart,
  error,
  busy,
  onCart,
  onRetry,
  onReview,
  headingId,
}: {
  cart: Cart | null;
  error: string | null;
  busy: boolean;
  onCart: (cart: Cart) => void;
  onRetry: () => void;
  onReview: () => void;
  headingId: string;
}) {
  const [pending, setPending] = useState<string | null>(null);
  const [lineError, setLineError] = useState<string | null>(null);
  const groupLines = useGroupLines();

  const setQty = async (dishId: string, quantity: number) => {
    setPending(dishId);
    setLineError(null);
    try {
      const r = await api.setCartQuantity(dishId, quantity);
      onCart(r.cart);
    } catch (e) {
      setLineError(e instanceof ApiError ? e.message : 'Could not update the cart.');
    } finally {
      setPending(null);
    }
  };

  if (error && !cart) {
    return (
      <div className="cart-state">
        <h2 id={headingId}>Your cart</h2>
        <div className="notice notice-error" role="alert">
          <AlertIcon />
          <span>
            <strong>Cart didn't load</strong>
            {error}
          </span>
        </div>
        <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
          Try again
        </button>
      </div>
    );
  }
  if (!cart) {
    return (
      <div className="cart-state" aria-busy="true">
        <h2 id={headingId}>Your cart</h2>
        <div className="skeleton" style={{ height: 56 }} />
        <div className="skeleton" style={{ height: 56 }} />
      </div>
    );
  }
  if (!cart.items.length) {
    return (
      <div className="cart-state cart-empty">
        <h2 id={headingId}>Your cart</h2>
        <svg width="88" height="64" viewBox="0 0 88 64" aria-hidden="true" focusable="false">
          <ellipse cx="44" cy="56" rx="34" ry="5" fill="#ead9c2" />
          <path d="M10 30h68c0 14-14 24-34 24S10 44 10 30z" fill="#fdebcc" stroke="#cdb497" strokeWidth="2" />
          <path d="M30 22c0-6 6-6 6-12M44 22c0-6 6-6 6-12M58 22c0-6 6-6 6-12" stroke="#e98a15" strokeWidth="2.5" strokeLinecap="round" fill="none" />
        </svg>
        <p>
          <strong>Nothing here yet.</strong>
        </p>
        <p className="muted small">Tell Genie what you are craving. Dishes it adds show up here.</p>
        <GroupControls hasItems={false} />
      </div>
    );
  }

  const count = cart.items.reduce((s, i) => s + i.quantity, 0);
  const closed = cart.restaurant && !cart.restaurant.is_open;
  return (
    <div className="cart" data-testid="cart">
      <div className="cart-head">
        <h2 id={headingId}>Your cart</h2>
        <span className="muted small num">
          {count} item{count === 1 ? '' : 's'}
        </span>
      </div>
      {cart.restaurant ? (
        <p className="cart-restaurant">
          From <strong>{cart.restaurant.name}</strong>, {cart.restaurant.city}
        </p>
      ) : null}
      {closed ? (
        <div className="notice notice-error" role="alert" data-testid="cart-closed">
          <AlertIcon />
          <span>
            <strong>{cart.restaurant!.name} is closed</strong>
            It can't take orders right now. Ask Genie for something similar from an open kitchen.
          </span>
        </div>
      ) : null}
      <ul className="cart-lines">
        {cart.items.map((i) => (
          <li key={i.dish_id} className="cart-line" aria-busy={pending === i.dish_id}>
            <div className="cart-line-main">
              <span className="cart-line-name">{i.name}</span>
              <span className="row cart-line-meta">
                <DietMark type={i.veg_type} />
                {i.jain_friendly ? <JainBadge /> : null}
                <Spice level={i.spice_level} />
                <span className="muted small num">{rupees(i.unit_price)} each</span>
              </span>
              {groupLines ? <GroupLineNotes line={groupLines.get(i.dish_id)} /> : null}
            </div>
            <div className="stepper" role="group" aria-label={`Quantity of ${i.name}`}>
              <button
                type="button"
                className="stepper-btn"
                aria-label={i.quantity === 1 ? `Remove ${i.name}` : `One fewer ${i.name}`}
                disabled={pending !== null || busy}
                onClick={() => void setQty(i.dish_id, i.quantity - 1)}
              >
                <MinusIcon width={16} height={16} />
              </button>
              <span className="stepper-value num" aria-live="polite">
                {i.quantity}
              </span>
              <button
                type="button"
                className="stepper-btn"
                aria-label={`One more ${i.name}`}
                disabled={pending !== null || busy || i.quantity >= 50}
                onClick={() => void setQty(i.dish_id, i.quantity + 1)}
              >
                <PlusIcon width={16} height={16} />
              </button>
            </div>
            <span className="cart-line-total num">{rupees(i.line_total)}</span>
          </li>
        ))}
      </ul>
      {lineError ? (
        <p className="field-error" role="alert">
          {lineError}
        </p>
      ) : null}
      <dl className="cart-totals">
        {cart.eta ? (
          <div>
            <dt>
              <ClockIcon width={15} height={15} /> Arrives in
            </dt>
            <dd className="num">
              ~{cart.eta.total} min <span className="muted small">({cart.eta.prep} prep + {cart.eta.travel} ride)</span>
            </dd>
          </div>
        ) : null}
        <div className="cart-total">
          <dt>Total</dt>
          <dd className="num" data-testid="cart-total">{rupees(cart.total)}</dd>
        </div>
      </dl>
      <button type="button" className="btn btn-primary btn-block" disabled={busy || !!closed} onClick={onReview}>
        Review order with Genie
      </button>
      <p className="muted small cart-foot">Nothing is ordered until you confirm a preview.</p>
      <GroupControls hasItems />
    </div>
  );
}
