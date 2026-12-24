import { describe, expect, it } from 'vitest';
import { normaliseAllergens } from '@twiggy/domain';
import { statedAllergens } from './allergy-text';
import { parseIntentRules } from './intent';

// With no model at all, an allergy said in chat must still be understood.
const read = (text: string) => [...normaliseAllergens(parseIntentRules(text).extra_allergens).allergens].sort();

describe('allergies stated in chat, rules only', () => {
  it.each([
    ['I am allergic to peanuts, dairy and eggs', ['dairy', 'egg', 'peanut']],
    ['allergic to nuts and shellfish, get me a biryani', ['peanut', 'shellfish', 'tree_nut']],
    ['I have a dairy and egg allergy', ['dairy', 'egg']],
    ['Allergies: gluten, soy, egg. Order dinner', ['egg', 'gluten', 'soy']],
    ['no peanuts, no prawns please', ['peanut', 'shellfish']],
    ['मुझे मूंगफली से एलर्जी है, कुछ मीठा भेजो', ['peanut']],
    ['दूध और अंडा नहीं चाहिए', ['dairy', 'egg']],
    ['mujhe jhinga se allergy hai', ['shellfish']],
    ['mujhe doodh aur moongfali se allergy hai', ['dairy', 'peanut']],
    ['I am allergic to pista', ['tree_nut']],
    ['akhrot nahi chahiye', ['tree_nut']],
    ['doodh wali cheez nahi', ['dairy']],
    ['peanuts ke bina kuch bhej do', ['peanut']],
    ["I can't eat dry fruits", ['tree_nut']],
    ['penut allergy, order something', ['peanut']],
  ])('%s', (text, expected) => {
    expect(read(text)).toEqual(expected);
  });

  it.each([
    ['I am allergic to peanuts, get me paneer tikka', ['peanut']],
    ['allergic to peanuts, paneer tikka please', ['peanut']],
    ['I am allergic to peanuts get me paneer tikka', ['peanut']],
    ['paneer tikka, no nuts', ['peanut', 'tree_nut']],
    ['paneer butter masala bhej do', []],
    ['egg biryani and a lassi', []],
    ['do you have cheese pizza?', []],
  ])('does not exclude food that was asked for: %s', (text, expected) => {
    expect(read(text)).toEqual(expected);
  });

  it('is quick on long hostile text', () => {
    const t0 = performance.now();
    statedAllergens('allergic to milk, '.repeat(5000));
    expect(performance.now() - t0).toBeLessThan(1000);
  });
});
