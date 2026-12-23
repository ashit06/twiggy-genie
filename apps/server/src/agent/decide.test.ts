import { describe, expect, it } from 'vitest';
import type { Cart, CartItem } from '@twiggy/contracts';
import { decideAskOrAct, resolveEditTarget, type DecisionInput } from './decide';
import { parseIntentRules } from './intent';

const item = (dish_id: string, name: string, quantity = 1, spice_level = 3): CartItem => ({
  dish_id,
  name,
  unit_price: 200,
  quantity,
  line_total: 200 * quantity,
  veg_type: 'veg',
  jain_friendly: false,
  spice_level,
  allergens: [],
  prep_minutes: 15,
});

const cart = (...items: CartItem[]): Cart => ({
  restaurant: items.length ? { id: 'R001', name: 'Test Kitchen', city: 'Bengaluru', is_open: true } : null,
  items,
  total: items.reduce((s, i) => s + i.line_total, 0),
  eta: items.length ? { prep: 15, travel: 10, total: 25 } : null,
  version: items.length,
});

const input = (text: string, over: Partial<DecisionInput> = {}): DecisionInput => {
  const c = over.cart ?? cart();
  return { intent: parseIntentRules(text, { cartLines: c.items.length }), cart: c, turn: 3, lastAskedTurn: null, restaurant: null, ...over };
};

describe('decideAskOrAct: every row of LLD 8.3', () => {
  it('row 1: edit words and an empty cart -> ASK what to order', () => {
    const d = decideAskOrAct(input('make it two'));
    expect(d).toMatchObject({ action: 'ASK', reason: 'edit_empty_cart' });
    expect(decideAskOrAct(input('swap it'))).toMatchObject({ action: 'ASK', reason: 'edit_empty_cart' });
  });

  it('row 2: edit words that fit more than one cart line -> ASK which one', () => {
    const c = cart(item('D1', 'Paneer Tikka'), item('D2', 'Garlic Naan'));
    const d = decideAskOrAct(input('make it two', { cart: c }));
    expect(d).toMatchObject({ action: 'ASK', reason: 'edit_ambiguous' });
    if (d.action === 'ASK') expect(d.question).toContain('Paneer Tikka');
  });

  it('row 2 (resolved): edit words naming one line act on that line', () => {
    const c = cart(item('D1', 'Paneer Tikka'), item('D2', 'Garlic Naan'));
    const d = decideAskOrAct(input('remove the naan', { cart: c }));
    expect(d).toMatchObject({ action: 'ACT', target: { dish_id: 'D2' } });
  });

  it('row 3: a new order with no dish, cuisine, course, spice, price or ETA -> ASK', () => {
    const d = decideAskOrAct(input('order me something nice', { suggestion: "It's lunch time: a North Indian meal or biryani?" }));
    expect(d).toMatchObject({ action: 'ASK', reason: 'order_vague' });
    if (d.action === 'ASK') expect(d.question).toContain('lunch time');
  });

  it('row 3: each single constraint is enough to act', () => {
    for (const text of ['something spicy', 'any dessert', 'some biryani', 'food under 300', 'anything in 30 minutes', 'masala dosa please']) {
      expect(decideAskOrAct(input(text)).action, text).toBe('ACT');
    }
  });

  it('row 3: a profile budget does not count; diet, allergies, city and budget are never asked', () => {
    const d = decideAskOrAct(input('get me some food'));
    expect(d.action).toBe('ASK');
    if (d.action === 'ASK') expect(d.question).not.toMatch(/allerg|diet|city|budget/i);
  });

  it('row 4: named restaurant not found -> ASK with the near match by its real name', () => {
    const d = decideAskOrAct(
      input('order from Spice House 7', {
        restaurant: { query: 'Spice House 7', exact: null, near: [{ id: 'R007', name: 'Dosa Junction 7' }] },
      }),
    );
    expect(d).toMatchObject({ action: 'ASK', reason: 'restaurant_not_found' });
    if (d.action === 'ASK') {
      expect(d.question).toContain('Spice House 7');
      expect(d.question).toContain('Dosa Junction 7');
    }
  });

  it('row 4 (found): an exact name match acts', () => {
    const d = decideAskOrAct(input('order from Dosa Junction 7', { restaurant: { query: 'Dosa Junction 7', exact: { id: 'R007', name: 'Dosa Junction 7' }, near: [] } }));
    expect(d.action).toBe('ACT');
  });

  it('row 5: already asked in the previous turn -> ACT on a best assumption and state it', () => {
    const vague = decideAskOrAct(input('something nice', { turn: 4, lastAskedTurn: 3 }));
    expect(vague).toMatchObject({ action: 'ACT', assumedFor: 'order_vague' });
    if (vague.action === 'ACT') expect(vague.assumption).toBeTruthy();

    const c = cart(item('D1', 'Paneer Tikka'), item('D2', 'Garlic Naan'));
    const ambiguous = decideAskOrAct(input('make it two', { cart: c, turn: 4, lastAskedTurn: 3 }));
    expect(ambiguous).toMatchObject({ action: 'ACT', assumedFor: 'edit_ambiguous', target: { dish_id: 'D1' } });

    const notFound = decideAskOrAct(
      input('order from Spice House 7', { turn: 4, lastAskedTurn: 3, restaurant: { query: 'Spice House 7', exact: null, near: [{ id: 'R007', name: 'Dosa Junction 7' }] } }),
    );
    expect(notFound).toMatchObject({ action: 'ACT', assumedFor: 'restaurant_not_found' });
    if (notFound.action === 'ACT') expect(notFound.assumption).toContain('Spice House 7');
  });

  it('row 5 only covers the immediately previous turn', () => {
    expect(decideAskOrAct(input('something nice', { turn: 5, lastAskedTurn: 3 })).action).toBe('ASK');
  });

  it('row 6: everything else -> ACT; "make it two" with one cart line acts on it', () => {
    const c = cart(item('D1', 'Paneer Tikka'));
    expect(decideAskOrAct(input('make it two', { cart: c }))).toMatchObject({ action: 'ACT', target: { dish_id: 'D1' }, assumption: null });
    expect(decideAskOrAct(input('where is my order')).action).toBe('ACT');
    expect(decideAskOrAct(input('Spicy veg under 300 in 30 minutes')).action).toBe('ACT');
  });

  it('Hinglish questions are asked in Hinglish', () => {
    const d = decideAskOrAct(input('kuch bhej do yaar, bhook lagi hai'));
    expect(d.action).toBe('ASK');
    if (d.action === 'ASK') expect(d.question).toMatch(/mann|khaane/);
  });

  it('resolveEditTarget breaks no ties', () => {
    const c = cart(item('D1', 'Paneer Tikka Masala'), item('D2', 'Paneer Tikka Roll'));
    expect(resolveEditTarget(parseIntentRules('remove the paneer tikka', { cartLines: 2 }), c)).toBeNull();
    expect(resolveEditTarget(parseIntentRules('remove the roll', { cartLines: 2 }), c)?.dish_id).toBe('D2');
  });
});
