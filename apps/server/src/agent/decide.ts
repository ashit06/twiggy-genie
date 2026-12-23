import type { Cart, CartItem } from '@twiggy/contracts';
import { isVagueOrder, normaliseText, type Intent } from './intent';

// decideAskOrAct (LLD 8.3). Pure: the same inputs always give the same
// decision. Diet, allergies, city and budget are never asked: they are in the
// profile.

export type AskReason = 'edit_empty_cart' | 'edit_ambiguous' | 'order_vague' | 'restaurant_not_found';

export interface RestaurantLookup {
  /** The name as the user wrote it. */
  query: string;
  /** An exact name match in the user's city, if any. */
  exact: { id: string; name: string } | null;
  /** Near matches, labelled not exact by the catalogue. */
  near: { id: string; name: string }[];
}

export interface DecisionInput {
  intent: Intent;
  cart: Cart;
  /** 1-based number of this user turn in the conversation. */
  turn: number;
  lastAskedTurn: number | null;
  restaurant: RestaurantLookup | null;
  /** A time-of-day hint for vague requests, e.g. "It's breakfast time: dosa or idli?" */
  suggestion?: string | null;
}

export type Decision =
  | { action: 'ASK'; reason: AskReason; question: string }
  | {
      action: 'ACT';
      /** Set when we act on a best guess after already asking; the reply must state it. */
      assumption: string | null;
      /** Why we would have asked, when acting on an assumption. */
      assumedFor: AskReason | null;
      /** Cart line an edit applies to, when resolved. */
      target: CartItem | null;
    };

const tokenSet = (s: string) => new Set(normaliseText(s).split(/[^a-z0-9]+/).filter((w) => w.length > 2));

/**
 * Which cart line an edit means. One line: that line. Several: the unique
 * line whose name shares the most words with the target words; null when
 * none or a tie.
 */
export function resolveEditTarget(intent: Intent, cart: Cart): CartItem | null {
  if (cart.items.length === 0) return null;
  if (cart.items.length === 1) return cart.items[0]!;
  const words = tokenSet([intent.edit_target, intent.dish].filter(Boolean).join(' '));
  if (!words.size) return null;
  const scored = cart.items
    .map((item) => ({ item, score: [...tokenSet(item.name)].filter((w) => words.has(w)).length }))
    .sort((a, b) => b.score - a.score);
  const [best, second] = scored;
  if (!best || best.score === 0) return null;
  if (second && second.score === best.score) return null;
  return best.item;
}

const t = (intent: Intent, en: string, hi: string) => (intent.language === 'hinglish' ? hi : en);

function question(reason: AskReason, input: DecisionInput): string {
  const { intent, cart, restaurant } = input;
  switch (reason) {
    case 'edit_empty_cart':
      return t(intent, 'Your cart is empty, so there is nothing to change yet. What would you like to order?', 'Aapka cart abhi khaali hai. Kya order karna hai?');
    case 'edit_ambiguous': {
      const names = cart.items.map((i) => `${i.name} (x${i.quantity})`).join(', ');
      return t(intent, `Which one should I change: ${names}?`, `Kaunsa badlun: ${names}?`);
    }
    case 'order_vague': {
      const hint = input.suggestion ? ` ${input.suggestion}` : '';
      return t(
        intent,
        `Happy to help. What are you in the mood for: a dish, a cuisine, something spicy or mild, a price limit, or how fast it should arrive?${hint}`,
        `Zaroor. Kya khaane ka mann hai: koi dish, cuisine, teekha ya halka, price limit, ya kitni jaldi chahiye?${hint}`,
      );
    }
    case 'restaurant_not_found': {
      const name = restaurant?.query ?? 'that restaurant';
      const near = restaurant?.near[0];
      if (near) {
        return t(
          intent,
          `I couldn't find "${name}" in your city. The closest name I have is ${near.name}. Do you mean ${near.name}, or should I look for something else?`,
          `"${name}" aapke shehar mein nahi mila. Sabse milta-julta naam ${near.name} hai. Kya ${near.name} chahiye, ya kuch aur dhoondhun?`,
        );
      }
      return t(
        intent,
        `I couldn't find "${name}" in your city. Should I look for similar food from another restaurant instead?`,
        `"${name}" aapke shehar mein nahi mila. Kya kisi aur restaurant se waisa kuch dhoondhun?`,
      );
    }
  }
}

function assumption(reason: AskReason, input: DecisionInput): string {
  const { intent, cart, restaurant } = input;
  switch (reason) {
    case 'edit_empty_cart':
      return t(intent, 'Your cart is still empty, so I will suggest something instead.', 'Cart abhi bhi khaali hai, isliye main kuch suggest karta hoon.');
    case 'edit_ambiguous': {
      const first = cart.items[0];
      return t(intent, `I'm assuming you mean ${first?.name ?? 'the first item'}.`, `Main maan raha hoon aap ${first?.name ?? 'pehla item'} ki baat kar rahe hain.`);
    }
    case 'order_vague':
      return t(intent, 'I picked popular options that suit this time of day.', 'Maine is waqt ke hisaab se popular options chune hain.');
    case 'restaurant_not_found':
      return t(
        intent,
        `I still couldn't find "${restaurant?.query ?? 'that restaurant'}", so I'm showing similar food from restaurants that exist. Nothing is ordered until you confirm.`,
        `"${restaurant?.query ?? 'woh restaurant'}" nahi mila, isliye milta-julta khana dikha raha hoon. Aapke confirm kiye bina kuch order nahi hoga.`,
      );
  }
}

export function decideAskOrAct(input: DecisionInput): Decision {
  const { intent, cart } = input;
  let reason: AskReason | null = null;
  let target: CartItem | null = null;

  if (intent.kind === 'edit') {
    if (cart.items.length === 0) reason = 'edit_empty_cart';
    else {
      target = resolveEditTarget(intent, cart);
      if (!target) reason = 'edit_ambiguous';
    }
  } else if (intent.kind === 'order') {
    if (input.restaurant && !input.restaurant.exact) reason = 'restaurant_not_found';
    else if (isVagueOrder(intent)) reason = 'order_vague';
  }

  if (!reason) return { action: 'ACT', assumption: null, assumedFor: null, target };

  const askedLastTurn = input.lastAskedTurn !== null && input.lastAskedTurn === input.turn - 1;
  if (askedLastTurn) {
    if (reason === 'edit_ambiguous') target = cart.items[0] ?? null;
    return { action: 'ACT', assumption: assumption(reason, input), assumedFor: reason, target };
  }
  return { action: 'ASK', reason, question: question(reason, input) };
}
