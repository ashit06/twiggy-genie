import {
  MILD_MAX,
  SPICY_MIN,
  SPICY_RELAXED_MIN,
  type AgentState,
  type Cart,
  type CartItem,
  type Diet,
  type PreviewOrderOutput,
} from '@twiggy/contracts';
import { contradictsDiet, stricterOf, type Intent } from './intent';

// Conversation constraints (LLD 8.1) and the preview check (LLD 8.2 step 4).
// Chat can add constraints and exclusions; it can never remove a profile
// allergen or loosen the profile diet (those live in the profile and are
// enforced by the services regardless of what is stored here).

export type Constraints = AgentState['constraints'];

export function spiceBounds(spice: Intent['spice'], target: CartItem | null, prev: Constraints): Pick<Constraints, 'minSpice' | 'maxSpice'> {
  switch (spice) {
    case 'spicy':
      return { minSpice: SPICY_MIN, maxSpice: undefined };
    case 'extra_spicy':
      return { minSpice: 5, maxSpice: undefined };
    case 'medium':
      return { minSpice: SPICY_RELAXED_MIN, maxSpice: undefined };
    case 'mild':
      return { minSpice: undefined, maxSpice: MILD_MAX };
    case 'less': {
      const current = target?.spice_level ?? prev.maxSpice ?? prev.minSpice ?? SPICY_RELAXED_MIN;
      return { minSpice: undefined, maxSpice: Math.max(0, current - 1) };
    }
    case 'more': {
      const current = target?.spice_level ?? prev.minSpice ?? 2;
      return { minSpice: Math.min(5, current + 1), maxSpice: undefined };
    }
    default:
      return { minSpice: prev.minSpice, maxSpice: prev.maxSpice };
  }
}

const strip = (c: Constraints): Constraints =>
  Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined)) as Constraints;

/**
 * Constraints after this turn's intent. A new order starts fresh (except the
 * chat exclusions and stricter diet, which last for the conversation); an
 * edit keeps the previous ones and overlays what was said.
 */
export function nextConstraints(prev: Constraints, intent: Intent, opts: { profileDiet: Diet; target: CartItem | null }): Constraints {
  const extraAllergens = [...new Set([...prev.extraAllergens, ...intent.extra_allergens])].sort();
  const wanted = stricterOf<Diet>(opts.profileDiet, intent.stricter_diet);
  const chatDiet = wanted && wanted !== opts.profileDiet ? (wanted as Exclude<Diet, 'nonveg'>) : undefined;
  // A chat diet is the user's own wish for this chat, never a profile rule
  // (the services enforce those). When the user later names a dish it rules
  // out ("veg biryani", then "chicken biryani"), the newer request wins.
  const named = [intent.dish, intent.edit_target].filter(Boolean).join(' ');
  const kept = prev.stricterDiet && !chatDiet && contradictsDiet(named, prev.stricterDiet) ? undefined : prev.stricterDiet;
  const stricterDiet = (stricterOf<Diet>(kept, chatDiet) ?? undefined) as Constraints['stricterDiet'];

  if (intent.kind === 'order') {
    return strip({
      extraAllergens,
      stricterDiet,
      maxTotal: intent.max_total ?? undefined,
      maxEta: intent.max_eta ?? undefined,
      cuisine: intent.cuisine ?? undefined,
      ...spiceBounds(intent.spice, null, { extraAllergens: [] }),
    });
  }
  if (intent.kind === 'edit') {
    return strip({
      ...prev,
      extraAllergens,
      stricterDiet,
      maxTotal: intent.max_total ?? prev.maxTotal,
      maxEta: intent.max_eta ?? prev.maxEta,
      cuisine: intent.cuisine ?? prev.cuisine,
      ...spiceBounds(intent.spice, opts.target, prev),
    });
  }
  return strip({ ...prev, extraAllergens, stricterDiet });
}

/**
 * Only the safety part of this turn's intent: chat exclusions and a stricter
 * diet, merged into the conversation's constraints. Called as soon as the
 * message is read, BEFORE any early return (a clarifying question, a
 * restaurant not found, a refusal), so an allergy said in chat is never
 * forgotten (attack finding 2). Pure tightening; limits and cuisine wait for
 * the turn that acts on them.
 */
export function withChatSafety(prev: Constraints, intent: Pick<Intent, 'extra_allergens' | 'stricter_diet' | 'dish' | 'edit_target'>, profileDiet: Diet | null): Constraints {
  if (profileDiet === null) {
    // Before the profile is read: allergens only (they never depend on it).
    return strip({ ...prev, extraAllergens: [...new Set([...prev.extraAllergens, ...intent.extra_allergens])].sort() });
  }
  return nextConstraints(prev, { ...emptySafetyIntent, ...intent, kind: 'question' } as Intent, { profileDiet, target: null });
}

const emptySafetyIntent: Partial<Intent> = { max_total: null, max_eta: null, cuisine: null, spice: null };

/** True when the chat added exclusions or a stricter diet that previews must be checked against. */
export const hasChatSafety = (c: Constraints) => c.extraAllergens.length > 0 || c.stricterDiet !== undefined;

/** True when `next` excludes something `prev` did not (a new chat allergen or a stricter chat diet). */
export function safetyTightened(prev: Constraints, next: Constraints): boolean {
  return next.extraAllergens.some((a) => !prev.extraAllergens.includes(a)) || next.stricterDiet !== prev.stricterDiet;
}

export interface Violation {
  /** allergen and diet are safety violations: such a preview is never offered. The others are limits the user may accept. */
  kind: 'total' | 'eta' | 'min_spice' | 'max_spice' | 'allergen' | 'diet';
  message: string;
}

export const isSafetyViolation = (v: Violation) => v.kind === 'allergen' || v.kind === 'diet';

/**
 * Check a preview against the stated constraints. `spiceRelaxed` is true when
 * a search this turn reported CONSTRAINT_RELAXED, in which case spice
 * SPICY_RELAXED_MIN counts as spicy (LLD 3).
 */
export function checkPreview(preview: Pick<PreviewOrderOutput, 'total' | 'eta' | 'items'>, c: Constraints, opts: { spiceRelaxed?: boolean } = {}): Violation[] {
  const out: Violation[] = [];
  if (c.maxTotal !== undefined && preview.total > c.maxTotal) {
    out.push({ kind: 'total', message: `The total is ₹${preview.total}, above the ₹${c.maxTotal} limit.` });
  }
  if (c.maxEta !== undefined && preview.eta.total > c.maxEta) {
    out.push({ kind: 'eta', message: `It arrives in about ${preview.eta.total} minutes, more than the ${c.maxEta} minutes asked for.` });
  }
  if (c.minSpice !== undefined) {
    const floor = opts.spiceRelaxed && c.minSpice === SPICY_MIN ? SPICY_RELAXED_MIN : c.minSpice;
    const mild = preview.items.filter((i) => i.spice_level < floor);
    if (mild.length) out.push({ kind: 'min_spice', message: `${mild.map((i) => i.name).join(', ')} is less spicy than asked (spice ${mild.map((i) => i.spice_level).join(', ')} of 5).` });
  }
  if (c.maxSpice !== undefined) {
    const hot = preview.items.filter((i) => i.spice_level > c.maxSpice!);
    if (hot.length) out.push({ kind: 'max_spice', message: `${hot.map((i) => i.name).join(', ')} is spicier than asked (spice ${hot.map((i) => i.spice_level).join(', ')} of 5, wanted at most ${c.maxSpice}).` });
  }
  return out;
}

/** Search arguments that the constraints force. Merged over the model's own arguments: tighten only. */
export function constraintSearchArgs(c: Constraints): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  if (c.extraAllergens.length) args.exclude_allergens = c.extraAllergens;
  // Eggetarian cannot be expressed in search; add_to_cart is checked in code instead.
  if (c.stricterDiet === 'veg' || c.stricterDiet === 'jain') args.veg_only = true;
  return args;
}

export const emptyCart = (): Cart => ({ restaurant: null, items: [], total: 0, eta: null, version: 0 });
