// Text handling for search (LLD 5): tokens, simple plurals, synonyms, typo
// tolerance, and a small query parser that turns words such as "spicy",
// "under 300", "in 30 minutes", "jain" or "no peanuts" into filters.
//
// Parsed words can only tighten a search. Allergy words are passed to the
// guardrails as extra allergens (the guardrails own the synonym table); this
// module never decides what is safe.

/** Size/variant suffixes in dish names, e.g. "Fish Fry (Large)". */
const VARIANT_SUFFIX = /\s*\((regular|large|combo|special)\)\s*$/i;

/** "Paneer Biryani (Combo)" -> "Paneer Biryani". Keeps "Veg Thali (Coastal)". */
export function baseDishName(name: string): string {
  return name.replace(VARIANT_SUFFIX, '').trim();
}

/** Lower case, rupee sign to "rs", digits split from letters, everything else to spaces. */
export function normaliseText(s: string): string {
  return s
    .toLowerCase()
    .replace(/₹/g, ' rs ')
    .replace(/(\d)([a-z])/g, '$1 $2')
    .replace(/([a-z])(\d)/g, '$1 $2')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

export function words(s: string): string[] {
  const n = normaliseText(s);
  return n ? n.split(' ') : [];
}

/** Simple plural folding, applied the same way to the index and the query. */
export function singular(w: string): string {
  if (w.length <= 3 || /\d/.test(w)) return w;
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (/(ch|sh|x|ss)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/** Common spellings and Indian-English synonyms, mapped to words used in the menu. */
const SYNONYMS: Record<string, string> = {
  biriyani: 'biryani',
  briyani: 'biryani',
  biriani: 'biryani',
  birani: 'biryani',
  panner: 'paneer',
  paner: 'paneer',
  panir: 'paneer',
  sweet: 'dessert',
  mithai: 'dessert',
  desert: 'dessert',
  pudding: 'dessert',
  idly: 'idli',
  dosai: 'dosa',
  vadai: 'vada',
  murgh: 'chicken',
  murg: 'chicken',
  shrimp: 'prawn',
  jhinga: 'prawn',
  chickpea: 'chole',
  chana: 'chole',
  channa: 'chole',
  potato: 'aloo',
  chineese: 'chinese',
  schezuan: 'schezwan',
  szechuan: 'schezwan',
  sichuan: 'schezwan',
  chowmein: 'noodle',
  kati: 'kathi',
  machli: 'fish',
  mutton: 'mutton',
  lamb: 'mutton',
  goat: 'mutton',
};

/** Two-word forms folded into one token before anything else. */
const BIGRAMS: Record<string, string> = {
  'sea food': 'seafood',
  'ras malai': 'rasmalai',
  'chow mein': 'chowmein',
  'non veg': 'nonveg',
  'non vegetarian': 'nonveg',
  'pure veg': 'veg',
  'tree nut': 'tree_nut',
  'tree nuts': 'tree_nut',
  'pani poori': 'pani puri',
};

/** Index/query token: plural folded, then synonyms. */
export function canonicalToken(w: string): string {
  const s = singular(w);
  return SYNONYMS[w] ?? SYNONYMS[s] ?? s;
}

export function tokenSet(s: string): Set<string> {
  return new Set(words(s).map(canonicalToken));
}

/** Words that carry no food meaning in a request. */
const FILLER = new Set(
  `i im am me my we us our you your a an the some something anything any want wanna need needs like would love get
  give order ordering find show please pls plz for of to with and or from at in on that this which is are be can could
  will should food foods dish dishes meal meals item items option options good nice best tasty great delicious yummy
  lunch dinner breakfast brunch snack snacks supper tonight today now quick quickly fast one two three four five six
  seven eight nine ten people person persons office team family friends kids also just only really bit little stuff
  kind type light under below less than within upto up max maximum around about rs rupee rupees inr minute minutes min
  mins arrive arrives arriving arrival delivered delivery deliver eat eating craving crave mood hungry treat
  recommend recommended recommendation whatever they them there place restaurant restaurants cheap cheaper budget
  price priced cost costs time take takes taking hey hi hello something else other another more plate plates portion
  portions serving servings what whats which suggest suggestion something how much many have has had do does did
  thing things go let lets make it its by per each`
    .split(/\s+/)
    .filter(Boolean),
);

const NUMBER = /^\d+$/;
const MINUTE_WORDS = new Set(['min', 'mins', 'minute', 'minutes', 'm']);
const RUPEE_WORDS = new Set(['rs', 'rupee', 'rupees', 'inr']);
const PRICE_OPS = ['under', 'below', 'upto', 'within', 'max', 'maximum', 'budget', 'around', 'cheaper', 'less'];
const NEGATIONS = new Set(['no', 'without', 'avoid', 'exclude', 'except', 'skip', 'minus']);

/** Spice phrases, longest first so "less spicy" wins over "spicy". */
const SPICE_PHRASES: Array<{ words: string[]; min?: number; max?: number; relaxable?: boolean }> = [
  ...[
    ['not', 'too', 'spicy'],
    ['not', 'very', 'spicy'],
    ['less', 'spicy'],
    ['less', 'spice'],
    ['less', 'spiced'],
    ['not', 'spicy'],
    ['non', 'spicy'],
    ['no', 'spice'],
    ['no', 'spicy'],
    ['without', 'spice'],
    ['low', 'spice'],
    ['low', 'spicy'],
    ['not', 'hot'],
    ['less', 'hot'],
    ['mild'],
    ['bland'],
  ].map((w) => ({ words: w, max: 1 })),
  ...[
    ['medium', 'spicy'],
    ['medium', 'spice'],
    ['mildly', 'spicy'],
    ['bit', 'spicy'],
    ['little', 'spicy'],
    ['slightly', 'spicy'],
    ['medium'],
  ].map((w) => ({ words: w, min: 2, max: 3 })),
  ...[
    ['very', 'spicy'],
    ['extra', 'spicy'],
    ['super', 'spicy'],
    ['really', 'spicy'],
    ['too', 'spicy'],
    ['very', 'hot'],
  ].map((w) => ({ words: w, min: 5, relaxable: true })),
  ...[['spicy'], ['spice'], ['spiced'], ['spicey'], ['hot'], ['teekha'], ['tikha'], ['fiery']].map((w) => ({
    words: w,
    min: 4,
    relaxable: true,
  })),
];

export interface NameQuery {
  /** The words as typed, e.g. "spice house 7". */
  text: string;
  /** Name words without the number, e.g. ["spice", "house"]. */
  stem: string[];
  number: number | null;
}

export interface ParsedQuery {
  /** Required food words (canonical). Every one must match the dish name or cuisine. */
  terms: string[];
  /** Words we could not place; dropped when known words remain. */
  unknown: string[];
  /** Dishes whose name or cuisine contains these are left out ("no chicken"). */
  excludeTerms: string[];
  /** Raw allergy words from the text ("no peanuts", "gluten free"), for the guardrails. */
  extraAllergens: string[];
  minSpice?: number;
  maxSpice?: number;
  /** Whether a "spicy" minimum may be relaxed to SPICY_RELAXED_MIN when nothing matches. */
  spicyRelaxable: boolean;
  maxPrice?: number;
  maxEta?: number;
  vegOnly: boolean;
  nonvegOnly: boolean;
  jainOnly: boolean;
  name: NameQuery | null;
}

export interface QueryVocabulary {
  /** Canonical tokens from dish names and cuisines. */
  food: ReadonlySet<string>;
  /** Restaurant name stems, e.g. "spice house". */
  nameStems: ReadonlySet<string>;
  /** Every word used in restaurant names (without numbers). */
  nameWords: ReadonlySet<string>;
  /** True when the word is a known allergen or synonym (asks the guardrails). */
  isAllergenWord(word: string): boolean;
}

/** Optimal string alignment distance (Levenshtein plus adjacent swaps). */
export function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  const d: number[][] = Array.from({ length: m + 1 }, (_, i) => Array.from({ length: n + 1 }, (_, j) => (i === 0 ? j : j === 0 ? i : 0)));
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1]![j]! + 1, d[i]![j - 1]! + 1, d[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2]![j - 2]! + 1);
      d[i]![j] = v;
    }
  }
  return d[m]![n]!;
}

/** Closest known food word for a typo ("chiken" -> "chicken"), or null. Short words are never guessed. */
export function fuzzyFood(word: string, food: ReadonlySet<string>): string | null {
  if (word.length < 5) return null;
  const maxDist = word.length >= 8 ? 2 : 1;
  let best: string | null = null;
  let bestDist = Infinity;
  for (const t of food) {
    if (Math.abs(t.length - word.length) > maxDist || t.length < 4) continue;
    const dist = editDistance(word, t);
    if (dist <= maxDist && (dist < bestDist || (dist === bestDist && best !== null && t < best))) {
      best = t;
      bestDist = dist;
    }
  }
  return best;
}

function foldBigrams(ws: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < ws.length; i++) {
    const pair = `${ws[i]} ${ws[i + 1] ?? ''}`;
    const folded = BIGRAMS[pair];
    if (folded && i + 1 < ws.length) {
      out.push(...folded.split(' '));
      i++;
    } else out.push(ws[i]!);
  }
  return out;
}

const startsWith = (ws: readonly string[], at: number, phrase: readonly string[]) => phrase.every((p, k) => ws[at + k] === p);

/**
 * Find a restaurant-name lookup such as "Spice House 7" or "dosa junction".
 * Returns the name and the words left over for the food search.
 */
export function detectName(ws: string[], vocab: QueryVocabulary): { name: NameQuery | null; rest: string[] } {
  // 1. A known two-word stem, optionally followed by a number.
  for (let i = 0; i + 1 < ws.length; i++) {
    const stem = `${ws[i]} ${ws[i + 1]}`;
    if (!vocab.nameStems.has(stem)) continue;
    const num = ws[i + 2] !== undefined && NUMBER.test(ws[i + 2]!) ? Number(ws[i + 2]) : null;
    const end = i + 2 + (num === null ? 0 : 1);
    return {
      name: { text: ws.slice(i, end).join(' '), stem: [ws[i]!, ws[i + 1]!], number: num },
      rest: [...ws.slice(0, i), ...ws.slice(end)],
    };
  }
  // 2. Up to two name-like words followed by a number ("spice hut 7",
  //    "junction 7"). A word qualifies if restaurant names use it, or if it is
  //    neither filler nor food (a typo such as "hut"). At least one word must
  //    come from a real name, and at least one must not be a food word, so
  //    "biryani for 2" and "order 10 paneer" stay food searches.
  const nameLike = (w: string) => vocab.nameWords.has(w) || (!FILLER.has(w) && !NUMBER.test(w) && !vocab.food.has(canonicalToken(w)));
  for (let i = 0; i < ws.length; i++) {
    if (!NUMBER.test(ws[i]!)) continue;
    let start = i;
    while (start > 0 && i - start < 2 && nameLike(ws[start - 1]!)) start--;
    if (start === i) continue;
    const stem = ws.slice(start, i);
    if (!stem.some((w) => vocab.nameWords.has(w))) continue;
    if (stem.every((w) => vocab.food.has(canonicalToken(w)))) continue;
    return {
      name: { text: ws.slice(start, i + 1).join(' '), stem, number: Number(ws[i]) },
      rest: [...ws.slice(0, start), ...ws.slice(i + 1)],
    };
  }
  return { name: null, rest: ws };
}

/** Parse a free-text query into food words, filters and an optional restaurant name. */
export function parseQuery(query: string | undefined, vocab: QueryVocabulary): ParsedQuery {
  const parsed: ParsedQuery = {
    terms: [],
    unknown: [],
    excludeTerms: [],
    extraAllergens: [],
    spicyRelaxable: false,
    vegOnly: false,
    nonvegOnly: false,
    jainOnly: false,
    name: null,
  };
  if (!query?.trim()) return parsed;
  const detected = detectName(words(query), vocab);
  parsed.name = detected.name;
  const ws = foldBigrams(detected.rest);
  const minOf = (a: number | undefined, b: number) => (a === undefined ? b : Math.min(a, b));
  const maxOf = (a: number | undefined, b: number) => (a === undefined ? b : Math.max(a, b));
  const addPositive = (w: string) => {
    const t = canonicalToken(w);
    if (vocab.food.has(t)) parsed.terms.push(t);
    else {
      const guess = fuzzyFood(t, vocab.food);
      if (guess) parsed.terms.push(guess);
      else parsed.unknown.push(w);
    }
  };
  const addNegative = (w: string) => {
    if (vocab.isAllergenWord(w)) parsed.extraAllergens.push(w.replace(/_/g, ' '));
    else parsed.excludeTerms.push(canonicalToken(w));
  };

  for (let i = 0; i < ws.length; i++) {
    const w = ws[i]!;
    // Spice words and phrases.
    const spice = SPICE_PHRASES.find((p) => startsWith(ws, i, p.words));
    if (spice) {
      if (spice.min !== undefined) parsed.minSpice = maxOf(parsed.minSpice, spice.min);
      if (spice.max !== undefined) parsed.maxSpice = minOf(parsed.maxSpice, spice.max);
      if (spice.relaxable) parsed.spicyRelaxable = true;
      i += spice.words.length - 1;
      continue;
    }
    // "allergic to X".
    if ((w === 'allergic' || w === 'allergy') && ws[i + 1] === 'to' && ws[i + 2]) {
      addNegative(ws[i + 2]!);
      i += 2;
      continue;
    }
    // "no X", "without X".
    if (NEGATIONS.has(w) && ws[i + 1] && !FILLER.has(ws[i + 1]!)) {
      addNegative(ws[i + 1]!);
      i += 1;
      continue;
    }
    // "X free" ("gluten free").
    if (ws[i + 1] === 'free' && !FILLER.has(w) && !NUMBER.test(w)) {
      addNegative(w);
      i += 1;
      continue;
    }
    // Minutes: "30 minutes", "in 30 mins".
    if (NUMBER.test(w) && ws[i + 1] !== undefined && MINUTE_WORDS.has(ws[i + 1]!)) {
      parsed.maxEta = minOf(parsed.maxEta, Number(w));
      i += 1;
      continue;
    }
    // Price: "under 300", "below rs 300", "less than 300", "300 rs".
    if (PRICE_OPS.includes(w)) {
      let j = i + 1;
      if (ws[j] === 'than') j++;
      if (ws[j] !== undefined && RUPEE_WORDS.has(ws[j]!)) j++;
      if (ws[j] !== undefined && NUMBER.test(ws[j]!)) {
        const n = Number(ws[j]);
        if (ws[j + 1] !== undefined && MINUTE_WORDS.has(ws[j + 1]!)) {
          parsed.maxEta = minOf(parsed.maxEta, n);
          i = j + 1;
        } else {
          parsed.maxPrice = minOf(parsed.maxPrice, n);
          i = j + (ws[j + 1] !== undefined && RUPEE_WORDS.has(ws[j + 1]!) ? 1 : 0);
        }
        continue;
      }
    }
    if (RUPEE_WORDS.has(w) && ws[i + 1] !== undefined && NUMBER.test(ws[i + 1]!)) {
      parsed.maxPrice = minOf(parsed.maxPrice, Number(ws[i + 1]));
      i += 1;
      continue;
    }
    if (NUMBER.test(w) && ws[i + 1] !== undefined && RUPEE_WORDS.has(ws[i + 1]!)) {
      parsed.maxPrice = minOf(parsed.maxPrice, Number(w));
      i += 1;
      continue;
    }
    // Diet-style preferences. They only narrow; the profile diet still applies.
    if (w === 'nonveg') {
      parsed.nonvegOnly = true;
      continue;
    }
    if (w === 'veg' || w === 'vegetarian' || w === 'veggie') {
      parsed.vegOnly = true;
      continue;
    }
    if (w === 'jain') {
      parsed.jainOnly = true;
      continue;
    }
    if (FILLER.has(w) || NUMBER.test(w)) continue;
    addPositive(w);
  }
  parsed.terms = [...new Set(parsed.terms)];
  parsed.excludeTerms = [...new Set(parsed.excludeTerms)];
  parsed.extraAllergens = [...new Set(parsed.extraAllergens)];
  return parsed;
}
