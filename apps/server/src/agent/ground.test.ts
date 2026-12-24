import { describe, expect, it } from 'vitest';
import { dishSupported, editDistance, foodWords, groundModelIntent, sameWord, withoutName } from './ground';
import { emptyIntent, isVagueOrder, mergeIntents, parseIntentRules, type Intent } from './intent';
import { latinise } from './lexicon';

// Item 2 of the Phase 3 fix list: a vague request must ask once even when the
// extraction model fills in a preference the user never stated. The model's
// reading is simulated here (no real model): the worst case is a model that
// always invents a dish, cuisine, course, spice and limits.

const order = (fields: Partial<Intent>): Intent => ({ ...emptyIntent(), kind: 'order', ...fields });

/** What Genie does: rules, plus the model grounded in the text, merged. */
function read(text: string, model: Partial<Intent>): Intent {
  const rules = parseIntentRules(text);
  const grounded = groundModelIntent(order(model), text, rules.restaurant_name);
  const ruled = !rules.restaurant_name && grounded.restaurant_name ? parseIntentRules(text, { restaurantName: grounded.restaurant_name }) : rules;
  return mergeIntents(ruled, grounded);
}

/** A model that invents everything. */
const INVENTIVE: Partial<Intent> = { dish: 'pav bhaji', cuisine: 'Street Food', course: 'main', spice: 'medium', max_total: 300, max_eta: 30 };

describe('vague requests stay vague whatever the model invents', () => {
  it.each([
    'something nice',
    'kuch accha sa',
    'kuch accha sa bhej do',
    'order me something nice',
    'something good',
    'get me something tasty',
    'kuch tasty sa',
    'kuch badhiya bhejo',
    'surprise me',
    'anything is fine',
    'I am hungry',
    'bhook lagi hai',
    'kuch bhi chalega',
    'feed me',
    'order something',
    'kuch accha khana bhej do',
    'something nice for dinner please'.replace(' for dinner', ''),
    'मुझे कुछ अच्छा चाहिए',
    'कुछ अच्छा सा भेजो',
    'your choice',
    'recommend something popular',
    'something special today',
  ])('%j asks', (text) => {
    const intent = read(text, INVENTIVE);
    expect(intent.dish, text).toBeNull();
    expect(intent.cuisine, text).toBeNull();
    expect(isVagueOrder(intent), text).toBe(true);
  });
});

describe('requests that name something still act, in any wording', () => {
  it.each<[string, Partial<Intent>]>([
    ['pav bhaji', { dish: 'pav bhaji' }],
    ['chiken biryani', { dish: 'chicken biryani', cuisine: 'Biryani' }],
    ['briyani', { dish: 'biryani' }],
    ['panner tikka', { dish: 'paneer tikka' }],
    ['one masala dosa', { dish: 'masala dosa', cuisine: 'South Indian' }],
    ['momos', { dish: 'momos', cuisine: 'Chinese' }],
    ['noodles chahiye', { dish: 'hakka noodles', cuisine: 'Chinese' }],
    ['anda curry bhejo', { dish: 'egg curry' }],
    ['machli fry', { dish: 'fish fry', cuisine: 'Seafood' }],
    ['murgh makhani', { dish: 'butter chicken', cuisine: 'North Indian' }],
    ['chawal aur dal', { dish: 'dal rice' }],
    ['kuch meetha', { course: 'dessert', cuisine: 'Desserts' }],
    ['something sweet', { course: 'dessert' }],
    ['kuch thanda peena hai', { course: 'drink' }],
    ['breakfast please', { course: 'breakfast' }],
    ['nashta bhejo', { course: 'breakfast' }],
    ['something spicy', { spice: 'spicy' }],
    ['kuch teekha', { spice: 'spicy' }],
    ['something mild', { spice: 'mild' }],
    ['anything under 200', { max_total: 200 }],
    ['kuch bhi 250 ke andar', { max_total: 250 }],
    ['something cheap', { max_total: 200 }],
    ['jaldi kuch bhejo', { max_eta: 30 }],
    ['something quick', { max_eta: 30 }],
    ['chinese', { cuisine: 'Chinese' }],
    ['south indian food', { cuisine: 'South Indian' }],
    ['something light', { cuisine: 'Healthy' }],
    ['a salad', { dish: 'salad', cuisine: 'Healthy' }],
    ['मुझे पनीर चाहिए', { dish: 'paneer' }],
    ['बिरयानी भेजो', { dish: 'biryani' }],
    ['dosa from Dosa Junction 7', { dish: 'dosa', restaurant_name: 'Dosa Junction 7' }],
    ['lunch', { course: 'main' }],
  ])('%j acts', (text, model) => {
    const intent = read(text, model);
    expect(isVagueOrder(intent), `${text} -> ${JSON.stringify(intent)}`).toBe(false);
  });
});

describe('restaurant names are not food', () => {
  it.each([
    ['Dosa House 41 se kuch bhi order kar do', 'Dosa House 41'],
    ['order something from Dosa Junction 7', 'Dosa Junction 7'],
    ['order from Biryani Hub 96, whatever they recommend', 'Biryani Hub 96'],
    ['dosa house 41 se kuch bhi bhej do', 'dosa house 41'],
  ])('%j: dish and cuisine from the name are dropped', (text, name) => {
    const intent = read(text, { dish: 'dosa', cuisine: 'Biryani', restaurant_name: name });
    expect(intent.dish).toBeNull();
    expect(intent.cuisine).toBeNull();
    expect(intent.restaurant_name?.toLowerCase()).toBe(name.toLowerCase());
    expect(isVagueOrder(intent)).toBe(false); // the restaurant itself is something to act on
  });

  it('food named separately from the restaurant is kept', () => {
    expect(read('dosa from Dosa Junction 7', { dish: 'dosa', restaurant_name: 'Dosa Junction 7' }).dish).toBe('dosa');
    expect(read('biryani from Biryani Hub 96', { dish: 'biryani', restaurant_name: 'Biryani Hub 96' }).dish).toBe('biryani');
    expect(parseIntentRules('masala dosa from Spice House 7').dish).toBe('masala dosa');
  });

  it('a restaurant name the model invented is dropped', () => {
    expect(read('something nice', { restaurant_name: 'Dosa Cafe 21' }).restaurant_name).toBeNull();
  });
});

describe('helpers', () => {
  it('typos need the same first letter and enough length', () => {
    expect(sameWord('chiken', 'chicken')).toBe(true);
    expect(sameWord('briyani', 'biryani')).toBe(true);
    expect(sameWord('panner', 'paneer')).toBe(true);
    expect(sameWord('nice', 'rice')).toBe(false);
    expect(sameWord('good', 'food')).toBe(false);
    expect(sameWord('dal', 'daal')).toBe(false); // short words: exact or translation only
    expect(sameWord('momo', 'momos')).toBe(true);
    expect(editDistance('abc', 'abcdef', 2)).toBe(3);
  });

  it('removes a name ignoring case and spacing, and keeps the rest', () => {
    expect(withoutName('order from DOSA  house 41 please', 'Dosa House 41').replace(/\s+/g, ' ').trim()).toBe('order from please');
    expect(withoutName('dosa house 410', 'Dosa House 41')).toBe('dosa house 410');
  });

  it('Devanagari food words are read', () => {
    expect(latinise('मुझे पनीर चाहिए')).toBe('mujhe paneer chahiye');
    expect(foodWords('मुझे पनीर चाहिए', null)).toContain('paneer');
    expect(dishSupported('Paneer Butter Masala', foodWords('पनीर', null))).toBe(true);
  });

  it('never touches allergens or a stricter diet', () => {
    const g = groundModelIntent(order({ extra_allergens: ['peanut'], stricter_diet: 'jain', loosen_request: true }), 'something nice', null);
    expect(g.extra_allergens).toEqual(['peanut']);
    expect(g.stricter_diet).toBe('jain');
  });
});
