import type { Profile, PreviewOrderOutput } from '@twiggy/contracts';
import { useEffect, useState } from 'react';
import { hasProfileConflict, profileConflicts, type PreviewAvailability } from '../lib/chat-model';
import { allergenLabel, countdown, rupees } from '../lib/format';
import { DietMark, JainBadge } from './DietMark';
import { AlertIcon, CheckIcon, ClockIcon, PinIcon, ShieldIcon } from './Icons';

const STATE_NOTE: Record<Exclude<PreviewAvailability, 'active' | 'blocked'>, string> = {
  superseded: 'Replaced by a newer preview below.',
  ordered: 'Ordered.',
  stale: 'Your cart changed after this preview. Ask Genie for a fresh one.',
  expired: 'This preview expired. Ask Genie for a fresh one.',
};

/**
 * The order preview. Total, arrival time, address and allergen status are
 * the four facts to read at a glance. A total above ₹2,000 comes back as a
 * second, visually distinct card. Confirm sends this card's own
 * confirmation id, so an old card can never place a newer cart.
 */
export function PreviewCard({
  preview,
  stage,
  availability,
  profile,
  busy,
  onConfirm,
  onChange,
}: {
  preview: PreviewOrderOutput;
  stage: 'first' | 'second';
  availability: PreviewAvailability;
  profile: Profile;
  busy: boolean;
  onConfirm: (confirmationId: string, stage: 'first' | 'second') => void;
  onChange: () => void;
}) {
  const active = availability === 'active';
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [active]);
  const msLeft = Date.parse(preview.expires_at) - now;
  const expired = active && msLeft <= 0;
  const state: PreviewAvailability = expired ? 'expired' : availability;
  const second = stage === 'second';
  const itemCount = preview.items.reduce((s, i) => s + i.quantity, 0);
  const contains = [...new Set(preview.items.flatMap((i) => i.allergens))];
  const notVerifiable = preview.warnings.find((w) => w.code === 'ALLERGEN_NOT_VERIFIABLE');
  // The tile is built from the items on this card checked against the profile
  // as it is now, never from the profile alone, so it cannot call a dish
  // "free of" something it contains.
  const conflicts = profileConflicts(preview.items, profile);
  const conflicted = hasProfileConflict(conflicts);
  const free = profile.allergens.filter((a) => !contains.includes(a)).map(allergenLabel);
  const custom = profile.custom_allergens.filter((c) => !conflicts.custom.includes(c)).map(allergenLabel);
  const profileAllergens = [...profile.allergens, ...profile.custom_allergens];
  const allergenLine = [free.length ? `Free of ${free.join(', ')}` : null, custom.length ? `${custom.join(', ')}: checked by dish name only` : null]
    .filter(Boolean)
    .join(' · ');
  const conflictReasons = [
    ...conflicts.allergens.map((a) => `contains ${allergenLabel(a)}`),
    ...conflicts.custom.map((c) => `a dish name matches ${allergenLabel(c)}`),
    ...conflicts.diet.map((n) => `${n} does not fit your diet`),
  ];
  const conflictText = conflictReasons.join('; ');
  const titleId = `pv-${preview.confirmation_id}-${stage}`;

  return (
    <section
      className={`preview ${second ? 'preview-second' : ''} ${state !== 'active' ? 'preview-inactive' : ''}`}
      aria-labelledby={titleId}
      data-testid={second ? 'preview-second' : 'preview'}
      data-confirmation-id={preview.confirmation_id}
      data-state={state}
    >
      {second ? (
        <div className="preview-banner">
          <AlertIcon />
          <div>
            <strong>Second confirmation</strong>
            <span>This order is above ₹2,000. Please check it once more.</span>
          </div>
        </div>
      ) : null}
      <header className="preview-head">
        <div>
          <p className="eyebrow">{second ? 'Confirm again to place' : 'Review your order'}</p>
          <h3 id={titleId}>{preview.restaurant.name}</h3>
        </div>
        {state === 'active' ? (
          <span className="pill num" aria-label={`Preview valid for ${countdown(msLeft)} more`}>
            <ClockIcon width={14} height={14} /> {countdown(msLeft)}
          </span>
        ) : (
          <span className={`pill ${state === 'ordered' ? 'pill-leaf' : state === 'blocked' ? 'pill-danger' : ''}`}>{state === 'ordered' ? 'Ordered' : state === 'expired' ? 'Expired' : state === 'blocked' ? 'Blocked' : 'Not active'}</span>
        )}
      </header>

      <dl className="glance">
        <div className="glance-total">
          <dt>Total</dt>
          <dd className="num" data-testid="preview-total">{rupees(preview.total)}</dd>
          <span className="glance-sub">{itemCount} item{itemCount === 1 ? '' : 's'} · all-inclusive</span>
        </div>
        <div>
          <dt><ClockIcon width={15} height={15} /> Arrives in</dt>
          <dd className="num" data-testid="preview-eta">~{preview.eta.total} min</dd>
          <span className="glance-sub num">{preview.eta.prep} min prep + {preview.eta.travel} min ride</span>
        </div>
        <div>
          <dt><PinIcon width={15} height={15} /> Deliver to</dt>
          <dd className="glance-address" data-testid="preview-address">{preview.delivery_address.text}</dd>
          <span className="glance-sub">{preview.delivery_address.city}</span>
        </div>
        <div className={conflicted ? 'glance-danger' : notVerifiable ? 'glance-warn' : 'glance-safe'}>
          <dt><ShieldIcon width={15} height={15} /> Allergens</dt>
          <dd data-testid="preview-allergens">
            {conflicted
              ? 'Does not fit your profile'
              : profileAllergens.length
                ? notVerifiable
                  ? 'Checked, with a caveat'
                  : 'Checked for you'
                : 'None on your profile'}
          </dd>
          <span className="glance-sub">
            {conflicted
              ? conflictText.charAt(0).toUpperCase() + conflictText.slice(1)
              : profileAllergens.length
                ? allergenLine
                : contains.length
                  ? `Contains ${contains.map(allergenLabel).join(', ')}`
                  : 'No listed allergens'}
          </span>
        </div>
      </dl>

      <ul className="preview-items">
        {preview.items.map((i) => (
          <li key={i.dish_id}>
            <DietMark type={i.veg_type} compact />
            <span className="preview-item-name">
              <span className="qty num">{i.quantity} ×</span> {i.name} {i.jain_friendly ? <JainBadge /> : null}
            </span>
            <span className="num">{rupees(i.line_total)}</span>
          </li>
        ))}
      </ul>
      {profileAllergens.length && contains.length ? (
        <p className="preview-contains small">Contains: {contains.map(allergenLabel).join(', ')}</p>
      ) : null}

      {preview.budget_exceeded && preview.budget_delta !== null ? (
        <div className="notice notice-warn" role="note">
          <AlertIcon />
          <span>
            <strong className="num">{rupees(preview.budget_delta)} over your {profile.budget !== null ? rupees(profile.budget) : ''} budget</strong>
            You can still order. Your budget is a guide, not a limit.
          </span>
        </div>
      ) : null}
      {notVerifiable ? (
        <div className="notice notice-warn" role="note">
          <AlertIcon />
          <span>{notVerifiable.message}</span>
        </div>
      ) : null}

      {state === 'active' ? (
        <div className="preview-actions">
          <button
            type="button"
            className={`btn ${second ? 'btn-confirm-second' : 'btn-primary'}`}
            disabled={busy}
            onClick={() => onConfirm(preview.confirmation_id, stage)}
          >
            <CheckIcon /> {second ? `Yes, place ${rupees(preview.total)} order` : `Confirm · ${rupees(preview.total)}`}
          </button>
          <button type="button" className="btn btn-ghost" onClick={onChange} disabled={busy}>
            Change something
          </button>
        </div>
      ) : (
        <p className="preview-note small">
          {state === 'blocked'
            ? `Your profile changed after this preview and it no longer fits: ${conflictText}. Ask Genie for a fresh one.`
            : STATE_NOTE[state]}
        </p>
      )}
    </section>
  );
}
