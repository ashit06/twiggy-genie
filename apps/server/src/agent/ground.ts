import type { Intent } from './intent';
import { COURSE_SUPPORT, CUISINE_SUPPORT, FOOD_GROUPS, GENERIC_WORDS, PRICE_WORDS, SPEED_WORDS, SPICE_STEMS, latinise } from './lexicon';

// Grounding the model's reading in the user's own words.
//
// The structured extraction model sometimes fills in a preference the user
// never stated: "something nice" came back as dish "pav bhaji", so Genie
// previewed a dish instead of asking once (LLD 8.3 row 3). Here a model-read
// dish, cuisine, course, spice, limit or restaurant name is kept only when the
// user's text supports it: the same word, a simple typo of it, a plural, or a
// known translation (Hinglish and Devanagari food words). Words inside the
// named restaurant's name never count as food ("Dosa House 41" is not a dosa).
//
// This only ever drops what the model added. It never touches allergens or a
// stricter diet (those only tighten and are kept as the model read them).

const tokensOf = (text: string) =>
  text
    .toLowerCase()
    .normalize('NFKC')
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);

/** Optimal string alignment distance (Levenshtein plus adjacent swaps), capped: returns cap+1 when larger. */
export function editDistance(a: string, b: string, cap = 2): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0]![j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[a.length]![b.length]!;
}

/**
 * Same word, plural, or a typo: one edit for words of 4 or more letters and
 * two for 8 or more, always with the same first letter ("nice" never supports
 * "rice"; "chiken" supports "chicken"; "briyani" supports "biryani").
 */
export function sameWord(a: string, b: string): boolean {
  if (a === b) return true;
  const strip = (w: string) => w.replace(/(es|s)$/, '');
  if (a.length >= 4 && b.length >= 4 && strip(a) === strip(b)) return true;
  if (a[0] !== b[0]) return false;
  const shortest = Math.min(a.length, b.length);
  if (shortest < 4) return false;
  return editDistance(a, b, 2) <= (shortest >= 8 ? 2 : 1);
}

/** Remove the restaurant's name from the text, ignoring case and spacing, so its words never count as food. */
export function withoutName(text: string, name: string | null | undefined): string {
  if (!name || !name.trim()) return text;
  const pattern = name
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('[\\s_-]+');
  return text.replace(new RegExp(`(?<![\\p{L}\\p{N}])${pattern}(?![\\p{L}\\p{N}])`, 'giu'), ' ');
}

/** The user's food words: latinised, the restaurant name removed, generic words dropped, translations added. */
export function foodWords(text: string, restaurantName: string | null | undefined): string[] {
  const base = tokensOf(withoutName(latinise(text), restaurantName)).filter((w) => !GENERIC_WORDS.has(w) && !/^\d+$/.test(w));
  const out = new Set(base);
  for (const w of base) {
    for (const group of FOOD_GROUPS) {
      if (group.some((g) => sameWord(g, w))) for (const g of group) out.add(g);
    }
  }
  return [...out];
}

const supports = (words: readonly string[], target: string) => words.some((w) => sameWord(w, target));

/** A dish counts when one of its own (non-generic) words is something the user said. */
export function dishSupported(dish: string, words: readonly string[]): boolean {
  const own = tokensOf(latinise(dish)).filter((w) => !GENERIC_WORDS.has(w) && w.length >= 3 && !/^\d+$/.test(w));
  return own.some((w) => supports(words, w));
}

export function cuisineSupported(cuisine: string, words: readonly string[]): boolean {
  const list = CUISINE_SUPPORT[cuisine] ?? [];
  const own = tokensOf(cuisine);
  return [...list, ...own.filter((w) => w !== 'indian' && w !== 'food')].some((w) => supports(words, w));
}

export function courseSupported(course: string, words: readonly string[]): boolean {
  return (COURSE_SUPPORT[course] ?? []).some((w) => supports(words, w));
}

/** The text without the restaurant name, lower case and latinised: for numbers and spice, price and speed words. */
function plainText(text: string, restaurantName: string | null | undefined): string {
  return withoutName(latinise(text), restaurantName).toLowerCase();
}

const NUMBER_WORDS = /\b(\d+|one|two|three|four|five|six|seven|eight|nine|ten|twenty|thirty|forty|fifty|hundred|thousand|sau|hazaar|hazar|ek|do|teen|char|chaar|paanch|panch|bees|tees|chalis|pachas|aadha|adha|half|double|couple)\b/;

/** True when the restaurant name the model read appears in the user's text (ignoring case and spacing). */
export function nameSupported(name: string, text: string): boolean {
  return withoutName(latinise(text), name) !== latinise(text);
}

/**
 * The model's intent with every preference it added on its own removed.
 * `restaurantName` is the name the user wrote, when known: its words never
 * support a dish or cuisine.
 */
export function groundModelIntent(model: Intent, userText: string, restaurantName: string | null): Intent {
  const restaurant = model.restaurant_name && nameSupported(model.restaurant_name, userText) ? model.restaurant_name : null;
  const name = restaurantName ?? restaurant;
  const words = foodWords(userText, name);
  const plain = plainText(userText, name);
  const dish = model.dish && dishSupported(model.dish, words) ? model.dish : null;
  // A cuisine or course the model inferred from a dish the user did name is fine ("momos" -> Chinese).
  const cuisine = model.cuisine && (dish || cuisineSupported(model.cuisine, words)) ? model.cuisine : null;
  const course = model.course && (dish || courseSupported(model.course, words)) ? model.course : null;
  const spice = model.spice && SPICE_STEMS.test(plain) ? model.spice : null;
  // A number in the text, or a stated price wish ("cheap", "sasta", "budget").
  const max_total = model.max_total !== null && (PRICE_WORDS.test(plain) || /\b\d{2,5}\b/.test(plain)) ? model.max_total : null;
  const max_eta = model.max_eta !== null && SPEED_WORDS.test(plain) ? model.max_eta : null;
  const quantity = model.quantity !== null && NUMBER_WORDS.test(plain) ? model.quantity : null;
  return { ...model, restaurant_name: restaurant, dish, cuisine, course, spice, max_total, max_eta, quantity };
}
