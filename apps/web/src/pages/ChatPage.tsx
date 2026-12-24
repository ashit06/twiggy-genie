import type { Cart } from '@twiggy/contracts';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import { CartContents } from '../components/CartPanel';
import { Composer } from '../components/Composer';
import { AlertIcon, BagIcon, CloseIcon, MicIcon } from '../components/Icons';
import { LogoMark } from '../components/Logo';
import { Markdown, preloadMarkdown } from '../components/Markdown';
import { OrderTracker } from '../components/OrderTracker';
import { PreviewCard } from '../components/PreviewCard';
import { SuggestionChips } from '../components/SuggestionChips';
import { ToolTrace } from '../components/ToolTrace';
import { api } from '../lib/api';
import { previewAvailability, previewPositions, waitingStatus, type AssistantMessage, type Message } from '../lib/chat-model';
import { DIET_LABEL, allergenLabel, rupees } from '../lib/format';
import { MEAL_GREETING, suggestionsFor } from '../lib/suggestions';
import { useProfile } from '../state/auth';
import { useChat } from '../state/chat';

const ERROR_TITLE: Partial<Record<string, string>> = {
  LLM_UNAVAILABLE: 'Genie is taking a short break',
  NETWORK: 'Connection lost',
  RATE_LIMITED: 'Too many messages at once',
  CONFIRMATION_STALE: 'Nothing was ordered',
  CONFIRMATION_EXPIRED: 'Nothing was ordered',
  CONFIRMATION_INVALID: 'Nothing was ordered',
};

function errorBody(m: AssistantMessage): string {
  if (!m.error) return '';
  if (m.error.code === 'LLM_UNAVAILABLE') return 'The assistant could not answer just now. Your cart is safe and nothing was ordered. Try again in a moment.';
  return m.error.message;
}

export function ChatPage() {
  const profile = useProfile();
  const { state, send, confirm, retry, setCart, newChat, cartError, reloadCart, speakReplies, setSpeakReplies } = useChat();
  const [focusSignal, setFocusSignal] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [hasOrders, setHasOrders] = useState(false);
  const [now] = useState(() => new Date());
  const scroller = useRef<HTMLDivElement>(null);
  const sheetClose = useRef<HTMLButtonElement>(null);
  const sheetOpener = useRef<HTMLButtonElement>(null);

  // Fetch the markdown chunk now, so it is usually ready before the first reply.
  useEffect(() => {
    void preloadMarkdown().catch(() => undefined);
  }, []);

  useEffect(() => {
    let cancelled = false;
    api
      .listOrders()
      .then((r) => {
        if (!cancelled) setHasOrders(r.orders.length > 0);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  const { meal, chips } = useMemo(() => suggestionsFor(now, { diet: profile.diet, hasOrders }), [now, profile.diet, hasOrders]);
  const positions = useMemo(() => previewPositions(state.messages), [state.messages]);

  const lastLength = state.messages.length;
  const lastMsg = state.messages[lastLength - 1];
  const contentKey = lastMsg?.role === 'assistant' ? `${lastMsg.parts.length}:${lastMsg.tools.length}:${lastMsg.parts.map((p) => (p.kind === 'text' ? p.text.length : 1)).join(',')}` : String(lastLength);
  useEffect(() => {
    const el = scroller.current;
    if (!el || !lastLength) return;
    el.scrollTo({ top: el.scrollHeight, behavior: 'auto' });
  }, [contentKey, lastLength]);

  // When a reply ends with a preview or order card, bring the card's top into view
  // so the total, address and arrival time are on screen, not scrolled past.
  const busy = state.busy;
  useEffect(() => {
    const el = scroller.current;
    if (!el || busy || !lastLength) return;
    const cards = el.querySelectorAll<HTMLElement>('.msg-assistant:last-child .preview, .msg-assistant:last-child .order-card');
    const card = cards[cards.length - 1];
    if (!card) return;
    const top = card.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - 12;
    if (top < el.scrollTop || card.getBoundingClientRect().bottom > el.getBoundingClientRect().bottom) el.scrollTo({ top, behavior: 'auto' });
  }, [busy, lastLength]);

  useEffect(() => {
    if (!sheetOpen) return;
    sheetClose.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setSheetOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [sheetOpen]);

  const closeSheet = () => {
    setSheetOpen(false);
    sheetOpener.current?.focus();
  };

  const reviewFromCart = () => {
    setSheetOpen(false);
    void send('Review my order', 'chip');
  };

  const lastDone = [...state.messages].reverse().find((m): m is AssistantMessage => m.role === 'assistant' && m.status !== 'streaming');
  const lastDoneText = lastDone ? lastDone.parts.map((p) => (p.kind === 'text' ? p.text : p.kind === 'preview' ? `Order preview, total ${rupees(p.preview.total)}.` : 'Order update.')).join(' ') : '';

  const cart = state.cart;
  const itemCount = cart?.items.reduce((s, i) => s + i.quantity, 0) ?? 0;
  const cartProps = { cart, error: cartError, busy: state.busy, onCart: setCart, onRetry: reloadCart, onReview: reviewFromCart };

  return (
    <div className="chat-layout">
      <section className={`chat-main ${itemCount ? 'has-cart-bar' : ''}`} aria-labelledby="chat-title">
        <header className="chat-head">
          <h1 id="chat-title" className="visually-hidden">
            Chat with Genie
          </h1>
          <ProfileSummary />
          {state.messages.length ? (
            <button type="button" className="btn btn-ghost btn-sm" onClick={newChat} disabled={state.busy}>
              New chat
            </button>
          ) : null}
        </header>
        <div className="chat-scroll" ref={scroller}>
          {state.messages.length === 0 ? (
            <div className="welcome">
              <LogoMark size={52} />
              <h2 className="welcome-title">{MEAL_GREETING[meal]}</h2>
              <p className="muted">Describe what you feel like eating. Genie finds dishes that fit your profile and shows you a preview before anything is ordered.</p>
              <SuggestionChips chips={chips} onPick={(c) => void send(c.message, 'chip')} disabled={state.busy} label="Suggestions for this time of day" />
              <p className="muted small welcome-voice">
                <MicIcon width={16} height={16} /> You can also tap the mic and just say it.
              </p>
            </div>
          ) : (
            <ol className="messages" aria-label="Conversation">
              {state.messages.map((m) => (
                <MessageView
                  key={m.id}
                  m={m}
                  positions={positions}
                  cart={cart}
                  busy={state.busy}
                  onConfirm={(id, stage) => void confirm(id, stage)}
                  onChange={() => setFocusSignal((n) => n + 1)}
                  onRetry={retry}
                  onCancelOrder={(id) => void send(`Cancel order ${id}`, 'chip')}
                />
              ))}
            </ol>
          )}
        </div>
        <div className="visually-hidden" aria-live="polite">
          {state.busy ? 'Genie is replying.' : lastDoneText}
        </div>
        <Composer busy={state.busy} onSend={(t, via) => void send(t, via)} speakReplies={speakReplies} onSpeakReplies={setSpeakReplies} focusSignal={focusSignal} />
      </section>

      <aside className="cart-aside" aria-labelledby="cart-heading">
        <CartContents {...cartProps} headingId="cart-heading" />
      </aside>

      {itemCount ? (
      <button
        type="button"
        ref={sheetOpener}
        className="cart-bar"
        onClick={() => setSheetOpen(true)}
        aria-haspopup="dialog"
        aria-expanded={sheetOpen}
        data-testid="cart-bar"
      >
        <BagIcon />
        <span className="num">
          {itemCount} item{itemCount === 1 ? '' : 's'} · {rupees(cart!.total)}
        </span>
        <span className="cart-bar-cta">View cart</span>
      </button>
      ) : null}
      {sheetOpen ? (
        <div className="sheet-backdrop" onClick={closeSheet}>
          <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="cart-heading-sheet" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="icon-btn sheet-close" onClick={closeSheet} ref={sheetClose} aria-label="Close cart">
              <CloseIcon />
            </button>
            <CartContents {...cartProps} headingId="cart-heading-sheet" />
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ProfileSummary() {
  const p = useProfile();
  const avoid = [...p.allergens.map(allergenLabel), ...p.custom_allergens.map(allergenLabel)];
  return (
    <p className="profile-summary" aria-label="Your profile">
      <span className="pill pill-leaf">{DIET_LABEL[p.diet]}</span>
      {avoid.length ? <span className="pill pill-danger">No {avoid.join(', ')}</span> : null}
      {p.budget !== null ? <span className="pill num">Budget {rupees(p.budget)}</span> : null}
      <span className="pill">{p.address.city}</span>
      <Link to="/profile" className="small">
        Edit
      </Link>
    </p>
  );
}

function MessageView({
  m,
  positions,
  cart,
  busy,
  onConfirm,
  onChange,
  onRetry,
  onCancelOrder,
}: {
  m: Message;
  positions: Map<string, 'active' | 'superseded' | 'ordered'>;
  cart: Cart | null;
  busy: boolean;
  onConfirm: (id: string, stage: 'first' | 'second') => void;
  onChange: () => void;
  onRetry: (assistantId: string) => void;
  onCancelOrder: (orderId: string) => void;
}) {
  const profile = useProfile();
  if (m.role === 'user') {
    return (
      <li className="msg msg-user">
        <div className="bubble">
          {m.text}
          {m.via === 'voice' ? (
            <span className="via">
              <MicIcon width={12} height={12} /> spoken
            </span>
          ) : null}
        </div>
      </li>
    );
  }
  const streaming = m.status === 'streaming';
  const waiting = streaming ? waitingStatus(m.tools) : null;
  return (
    <li className="msg msg-assistant" aria-busy={streaming}>
      <span className="avatar" aria-hidden="true">
        <LogoMark size={30} />
      </span>
      <div className="msg-body">
        <span className="visually-hidden">Genie:</span>
        {waiting ? (
          <p className="wait-status" role="status" data-testid="wait-status">
            <span className="spinner" aria-hidden="true" />
            <span>{waiting}</span>
          </p>
        ) : null}
        <ToolTrace tools={m.tools} streaming={streaming} />
        {m.parts.map((p, i) => {
          if (p.kind === 'text') {
            return (
              <div key={i} className="assistant-text">
                <Markdown text={p.text} />
              </div>
            );
          }
          if (p.kind === 'preview') {
            const position = positions.get(`${m.id}:${i}`) ?? 'superseded';
            const availability = previewAvailability({
              position,
              preview: p.preview,
              cart,
              profile,
            });
            return (
              <PreviewCard
                key={i}
                preview={p.preview}
                stage={p.stage}
                availability={availability}
                profile={profile}
                busy={busy}
                onConfirm={onConfirm}
                onChange={onChange}
              />
            );
          }
          if (p.status === 'CANCELLED') {
            return (
              <p key={i} className="notice notice-info small" data-testid="order-cancelled">
                Order {p.orderId} was cancelled.
              </p>
            );
          }
          return <OrderTracker key={i} orderId={p.orderId} order={p.order} onCancel={onCancelOrder} />;
        })}
        {streaming && !m.parts.length ? (
          <p className="typing" aria-label="Genie is thinking">
            <i />
            <i />
            <i />
          </p>
        ) : null}
        {m.error ? (
          <div className={`notice ${m.error.code === 'LLM_UNAVAILABLE' || m.error.code === 'NETWORK' ? 'notice-warn' : 'notice-error'}`} role="alert" data-testid="chat-error">
            <AlertIcon />
            <span>
              <strong>{ERROR_TITLE[m.error.code] ?? 'Something went wrong'}</strong>
              {errorBody(m)}
            </span>
            {m.error.retryable && m.canRetry && m.status !== 'streaming' ? (
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => onRetry(m.id)} disabled={busy}>
                Try again
              </button>
            ) : null}
          </div>
        ) : null}
        {m.usage && !streaming ? (
          <p className="usage small num">
            {(m.usage.ms / 1000).toFixed(1)} s · {m.usage.tokens.toLocaleString('en-IN')} tokens · {m.usage.model}
          </p>
        ) : null}
      </div>
    </li>
  );
}
