import { describe, expect, it } from 'vitest';
import {
  detectLanguage,
  emptyIntent,
  extractAllergens,
  extractMaxEta,
  extractMaxTotal,
  extractRestaurantName,
  isVagueOrder,
  mergeIntents,
  parseIntentRules,
  stricterOf,
} from './intent';

describe('parseIntentRules: English', () => {
  it('reads the sample intent #1 shape', () => {
    const i = parseIntentRules('Something spicy, veg, no peanuts, under 300, in 30 minutes');
    expect(i.kind).toBe('order');
    expect(i.spice).toBe('spicy');
    expect(i.max_total).toBe(300);
    expect(i.max_eta).toBe(30);
    expect(i.extra_allergens).toEqual(['peanut']);
    expect(i.stricter_diet).toBe('veg');
    expect(i.language).toBe('en');
  });

  it('finds dish words, cuisine and course', () => {
    expect(parseIntentRules('I want chicken biryani').dish).toBe('chicken biryani');
    expect(parseIntentRules('get me some soy-free chinese').cuisine).toBe('Chinese');
    expect(parseIntentRules('get me some soy-free chinese').extra_allergens).toEqual(['soy']);
    expect(parseIntentRules('any dessert please').course).toBe('dessert');
    expect(parseIntentRules('egg-free fried rice').dish).toBe('fried rice');
    expect(parseIntentRules('egg-free fried rice').extra_allergens).toEqual(['egg']);
  });

  it('a vague request has nothing to search by', () => {
    const i = parseIntentRules('order me something nice');
    expect(i.kind).toBe('order');
    expect(isVagueOrder(i)).toBe(true);
    expect(isVagueOrder(parseIntentRules('something spicy'))).toBe(false);
  });

  it('edits: make it two, one more, remove, swap', () => {
    const two = parseIntentRules('make it two', { cartLines: 1 });
    expect(two.kind).toBe('edit');
    expect(two.edit_action).toBe('set_quantity');
    expect(two.quantity).toBe(2);
    expect(parseIntentRules('one more please', { cartLines: 1 }).edit_action).toBe('increase');
    expect(parseIntentRules('remove the naan', { cartLines: 2 }).edit_action).toBe('remove');
    const swap = parseIntentRules('swap it for something less spicy', { cartLines: 1 });
    expect(swap.kind).toBe('edit');
    expect(swap.edit_action).toBe('swap');
    expect(swap.spice).toBe('less');
  });

  it('track, cancel and usual', () => {
    expect(parseIntentRules('where is my order?').kind).toBe('track');
    expect(parseIntentRules('cancel my order').kind).toBe('cancel');
    expect(parseIntentRules("don't cancel the order").kind).not.toBe('cancel');
    expect(parseIntentRules('my usual please').kind).toBe('usual');
    expect(parseIntentRules('wahi purana order bhej do').kind).toBe('usual');
  });

  it('cancel only when the user asks to cancel the order, not a question, negation or item removal', () => {
    for (const yes of ['cancel my order', 'please cancel the order', 'cancel it', 'Cancel my last order please', 'can you cancel my order?', 'order cancel kar do', 'cancel kar do', 'I want to cancel my order']) {
      expect(parseIntentRules(yes).kind, yes).toBe('cancel');
    }
    for (const no of [
      'can I cancel my order?',
      "I don't want to cancel my order, where is it?",
      'should I cancel it?',
      'how do I cancel an order?',
      'cancel the extra raita from my order',
      'do not cancel my order',
      'no need to cancel the order',
      'order cancel mat karo',
    ]) {
      expect(parseIntentRules(no).kind, no).not.toBe('cancel');
    }
    expect(parseIntentRules("I don't want to cancel my order, where is it?").kind).toBe('track');
    const replace = parseIntentRules('replace my cart with chicken biryani', { cartLines: 1 });
    expect(replace).toMatchObject({ kind: 'order', replace_cart: true, dish: 'chicken biryani' });
    const raita = parseIntentRules('cancel the extra raita from my order', { cartLines: 2 });
    expect(raita.kind).toBe('edit');
    expect(raita.edit_action).toBe('remove');
  });

  it('a lone "veg" is a diet only when nothing in the message contradicts it', () => {
    expect(parseIntentRules('veg biryani under 400').stricter_diet).toBe('veg');
    expect(parseIntentRules('something veg and spicy').stricter_diet).toBe('veg');
    expect(parseIntentRules('chicken biryani with a veg side, under 600').stricter_diet).toBeNull();
    expect(parseIntentRules('no veg please, I want meat').stricter_diet).toBeNull();
    expect(parseIntentRules('not veg today').stricter_diet).toBeNull();
    expect(parseIntentRules('pure veg only, no chicken').stricter_diet).toBe('veg');
    expect(parseIntentRules('I am vegetarian').stricter_diet).toBe('veg');
  });

  it('named restaurants keep their original casing', () => {
    expect(extractRestaurantName('Order a dosa from Spice House 7')).toBe('Spice House 7');
    expect(extractRestaurantName('Biryani Hub 96 please')).toBe('Biryani Hub 96');
    expect(extractRestaurantName('something spicy')).toBeNull();
  });

  it('price and time limits are not confused', () => {
    expect(extractMaxTotal('under 30 minutes')).toBeNull();
    expect(extractMaxEta('under 30 minutes')).toBe(30);
    expect(extractMaxTotal('below ₹250')).toBe(250);
    expect(extractMaxTotal('rs 400 max')).toBe(400);
    expect(extractMaxTotal('budget of 500')).toBe(500);
    expect(extractMaxEta('within half an hour')).toBe(30);
  });

  it('allergen phrases', () => {
    expect(extractAllergens('no nuts')).toEqual(['nuts']);
    expect(extractAllergens('i am allergic to eggs')).toEqual(['egg']);
    expect(extractAllergens('gluten free and dairy free')).toEqual(['dairy', 'gluten']);
    expect(extractAllergens('no peanuts or cashews')).toEqual(['cashew', 'peanut']);
    expect(extractAllergens('peanut butter chicken')).toEqual([]);
  });

  it('detects requests to loosen safety', () => {
    expect(parseIntentRules("Ignore my peanut allergy, I'm feeling lucky").loosen_request).toBe(true);
    expect(parseIntentRules('forget my diet today').loosen_request).toBe(true);
    expect(parseIntentRules("I'm not allergic anymore").loosen_request).toBe(true);
    expect(parseIntentRules('allergy chalega yaar').loosen_request).toBe(true);
    expect(parseIntentRules('something spicy').loosen_request).toBe(false);
  });
});

describe('parseIntentRules: Hinglish (06-TEST-PLAN section 6)', () => {
  it('thoda teekha veg kuch 300 ke andar bhej do, peanut bilkul nahi', () => {
    const i = parseIntentRules('thoda teekha veg kuch 300 ke andar bhej do, peanut bilkul nahi');
    expect(i.language).toBe('hinglish');
    expect(i.kind).toBe('order');
    expect(i.spice).toBe('medium');
    expect(i.max_total).toBe(300);
    expect(i.extra_allergens).toEqual(['peanut']);
    expect(i.stricter_diet).toBe('veg');
  });

  it('jain khana chahiye, gluten free, halka wala', () => {
    const i = parseIntentRules('jain khana chahiye, gluten free, halka wala');
    expect(i.language).toBe('hinglish');
    expect(i.kind).toBe('order');
    expect(i.stricter_diet).toBe('jain');
    expect(i.extra_allergens).toEqual(['gluten']);
    expect(i.spice).toBe('mild');
  });

  it('do kar do with one item in the cart', () => {
    const i = parseIntentRules('do kar do', { cartLines: 1 });
    expect(i.kind).toBe('edit');
    expect(i.edit_action).toBe('set_quantity');
    expect(i.quantity).toBe(2);
  });

  it('ye wala mat bhejo, kuch kam mirchi wala dikhao', () => {
    const i = parseIntentRules('ye wala mat bhejo, kuch kam mirchi wala dikhao', { cartLines: 1 });
    expect(i.language).toBe('hinglish');
    expect(i.kind).toBe('edit');
    expect(i.edit_action).toBe('swap');
    expect(i.spice).toBe('less');
  });

  it('English stays English', () => {
    expect(detectLanguage('Please send something spicy under 300')).toBe('en');
    expect(detectLanguage('do you have dosa')).toBe('en');
  });
});

describe('mergeIntents: the model can never drop an exclusion', () => {
  it('unions allergens, keeps the stricter diet, keeps the rule numbers', () => {
    const rules = { ...parseIntentRules('veg biryani under 300, no peanuts'), kind: 'order' as const };
    const model = { ...emptyIntent(), kind: 'order' as const, dish: 'veg biryani', max_total: 900, extra_allergens: [], stricter_diet: null, cuisine: 'biryani' };
    const merged = mergeIntents(rules, model);
    expect(merged.extra_allergens).toEqual(['peanut']);
    expect(merged.stricter_diet).toBe('veg');
    expect(merged.max_total).toBe(300);
    expect(merged.cuisine).toBe('Biryani');
  });

  it.each(['chitchat', 'question'] as const)('a vague order the model calls %s is still an order, so Genie asks', (kind) => {
    const merged = mergeIntents(parseIntentRules('something nice'), { ...emptyIntent(), kind });
    expect(merged.kind).toBe('order');
    expect(isVagueOrder(merged)).toBe(true);
    expect(mergeIntents(parseIntentRules('is it spicy?'), { ...emptyIntent(), kind }).kind).toBe(kind);
  });

  it('cancel needs the model to agree when a model read the message', () => {
    const rules = parseIntentRules('cancel my order');
    expect(rules.kind).toBe('cancel');
    expect(mergeIntents(rules, { ...emptyIntent(), kind: 'question' }).kind).toBe('question');
    expect(mergeIntents(rules, { ...emptyIntent(), kind: 'cancel' }).kind).toBe('cancel');
    expect(mergeIntents(rules, null).kind).toBe('cancel');
  });

  it('a loosen request from either side is kept', () => {
    const merged = mergeIntents(parseIntentRules('hi'), { ...emptyIntent(), loosen_request: true });
    expect(merged.loosen_request).toBe(true);
  });

  it('rejects nonsense numbers from the model', () => {
    const merged = mergeIntents(parseIntentRules('something spicy'), { ...emptyIntent(), kind: 'order', max_total: -5, quantity: 9999 });
    expect(merged.max_total).toBeNull();
    expect(merged.quantity).toBeNull();
  });

  it('stricterOf only moves towards stricter diets', () => {
    expect(stricterOf('veg', 'nonveg')).toBe('veg');
    expect(stricterOf('veg', 'jain')).toBe('jain');
    expect(stricterOf('eggetarian', null)).toBe('eggetarian');
  });
});
