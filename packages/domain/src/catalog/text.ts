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
  // "fries" would fold to "fry" and match "Fish Fry"; no menu has fries.
  fries: 'fries',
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
  thing things go let lets make it its by per each tiffin
  khana khaana chahiye chaiye chahie wala wali wale kuch thoda bhej bhejo bhejna dena de dedo kar karo karna ke ka ki
  se tak andar bilkul ekdum aur bhi mujhe mereko humko hamko hai hain ho yaar bhai accha acha dikhao dikha halka halki
  ye yeh woh koi kya sirf abhi jaldi nahi nahin nai mat na bina dalo dalna`
    .split(/\s+/)
    .filter(Boolean),
);

const NUMBER = /^\d+$/;
const MINUTE_WORDS = new Set(['min', 'mins', 'minute', 'minutes', 'm']);
const RUPEE_WORDS = new Set(['rs', 'rupee', 'rupees', 'inr']);
const PRICE_OPS = ['under', 'below', 'upto', 'within', 'max', 'maximum', 'budget', 'around', 'cheaper', 'less'];
const NEGATIONS = new Set(['no', 'without', 'avoid', 'exclude', 'except', 'skip', 'minus', 'bina']);
/**
 * Hindi negations that follow the word they negate: "peanut bilkul nahi",
 * "mirchi mat dalo", "pyaz ke bina". "bina" alone comes first ("bina pyaz"),
 * so it only negates backwards after "ke".
 */
const POST_NEGATIONS = new Set(['nahi', 'nahin', 'nai', 'mat', 'na']);
/** Words that may sit between a word and its trailing negation. */
const NEGATION_GAP = new Set(['bilkul', 'ekdum', 'ke', 'bhi', 'toh', 'to', 'please', 'pls', 'koi']);
/** Hindi words that follow a number to mean "up to": "300 ke andar", "300 se kam", "300 tak". */
const POST_LIMIT = new Set(['andar', 'kam', 'tak', 'niche', 'neeche']);
const OR_LESS = new Set(['less', 'below', 'lower', 'under', 'max', 'maximum', 'tak']);
const OR_MORE = new Set(['more', 'above', 'higher', 'plus', 'min', 'minimum']);
/** Words that start an explicit spice level: "spice level 3", "spice 2". */
const SPICE_LEVEL_WORDS = new Set(['spice', 'spicy', 'spiciness', 'teekha', 'tikha', 'mirchi', 'heat']);
/**
 * Words that never end a restaurant name before its number, so "spice level 2",
 * "dosa between 200 and 300" and "under 300" stay requests, not names.
 */
const NOT_NAME_WORDS = new Set([
  ...PRICE_OPS,
  ...NEGATIONS,
  ...SPICE_LEVEL_WORDS,
  'level', 'levels', 'between', 'and', 'or', 'than', 'rating', 'rated', 'star', 'stars', 'quantity', 'qty', 'pcs',
  'piece', 'pieces', 'pax', 'log', 'logo', 'jan', 'x', 'times', 'hot',
]);

/**
 * Common Devanagari food and request words, read as their Romanised form so a
 * query typed in Hindi script searches like the same words in Hinglish. Words
 * not in this table are reported back as not understood, never dropped
 * silently. Keys are compared without nukta, anusvara and chandrabindu.
 */
const DEVANAGARI: Readonly<Record<string, string>> = {
  पनीर: 'paneer', बिरयानी: 'biryani', बिर्यानी: 'biryani', डोसा: 'dosa', दोसा: 'dosa', इडली: 'idli', वडा: 'vada', वड़ा: 'vada',
  उपमा: 'upma', सांभर: 'sambar', सांबर: 'sambar', समोसा: 'samosa', चिकन: 'chicken', मुर्ग: 'chicken', मुर्गा: 'chicken',
  मटन: 'mutton', गोश्त: 'mutton', मछली: 'fish', फिश: 'fish', झींगा: 'prawn', प्रॉन: 'prawn', केकड़ा: 'crab', अंडा: 'egg',
  अंडे: 'egg', एग: 'egg', दाल: 'dal', मखनी: 'makhani', रोटी: 'roti', नान: 'naan', पराठा: 'paratha', परांठा: 'paratha',
  चावल: 'rice', राइस: 'rice', पुलाव: 'pulao', छोले: 'chole', चना: 'chole', भटूरे: 'bhature', राजमा: 'rajma', पाव: 'pav',
  भाजी: 'bhaji', आलू: 'aloo', गोभी: 'gobi', खीर: 'kheer', गुलाब: 'gulab', जामुन: 'jamun', रसमलाई: 'rasmalai',
  मिठाई: 'dessert', मीठा: 'dessert', मिष्ठान: 'dessert', डेज़र्ट: 'dessert', चाट: 'chaat', पानी: 'pani', पूरी: 'puri',
  पुरी: 'puri', भेल: 'bhel', नूडल्स: 'noodles', नूडल: 'noodles', मंचूरियन: 'manchurian', फ्राइड: 'fried', थाली: 'thali',
  सलाद: 'salad', टिक्का: 'tikka', कबाब: 'kebab', कोरमा: 'korma', बटर: 'butter', मसाला: 'masala', रोल: 'roll',
  तीखा: 'spicy', तीखी: 'spicy', मसालेदार: 'spicy', शाकाहारी: 'veg', वेज: 'veg', मांसाहारी: 'nonveg', चाइनीज़: 'chinese',
  चाइनीज: 'chinese', दक्षिण: 'south', भारतीय: 'indian', उत्तर: 'north', बिना: 'bina', नहीं: 'nahi', नही: 'nahi', मत: 'mat',
  और: 'aur', कम: 'kam', के: 'ke', से: 'se', अंदर: 'andar', तक: 'tak', रुपये: 'rs', रुपए: 'rs', मिनट: 'minute',
  खाना: 'khana', कुछ: 'kuch', चाहिए: 'chahiye', दो: 'do', एक: 'one', मूंगफली: 'peanut', दूध: 'milk', काजू: 'cashew',
};
const LOOSE_DEVANAGARI = /[\u0900-\u0902\u093c]/g;
const DEVANAGARI_LOOSE: ReadonlyMap<string, string> = new Map(
  Object.entries(DEVANAGARI).map(([k, v]) => [k.normalize('NFC').replace(LOOSE_DEVANAGARI, ''), v]),
);

/**
 * Rewrite Devanagari words and digits to their Roman form, and collect the
 * pieces of the query that cannot be read at all (emoji, unknown script),
 * so a search can say so instead of silently ignoring them.
 */
export function readableQuery(query: string): { text: string; unreadable: string[] } {
  const unreadable: string[] = [];
  const out: string[] = [];
  for (const raw of query.normalize('NFC').split(/\s+/)) {
    if (!raw) continue;
    // Devanagari digits to ASCII.
    const tok = raw.replace(/[\u0966-\u096f]/g, (d) => String(d.charCodeAt(0) - 0x0966));
    if (/[\u0900-\u097f]/.test(tok)) {
      const parts = tok.split(/([\u0900-\u097f]+)/).filter(Boolean);
      for (const part of parts) {
        if (/[\u0900-\u097f]/.test(part)) {
          const roman = DEVANAGARI_LOOSE.get(part.replace(LOOSE_DEVANAGARI, '').replace(/[\u0964\u0965]/g, ''));
          if (roman) out.push(roman);
          else if (part.replace(/[\u0964\u0965]/g, '')) unreadable.push(part);
        } else out.push(part);
      }
      continue;
    }
    if (!normaliseText(tok) && /[^\s\p{P}]/u.test(tok)) {
      unreadable.push(tok);
      continue;
    }
    // Latin words carrying emoji or other symbols: keep the words, report the rest.
    const symbols = tok.match(/[\p{Extended_Pictographic}\p{So}]+/gu);
    if (symbols) unreadable.push(...symbols);
    out.push(tok);
  }
  return { text: out.join(' '), unreadable };
}

/** Maximum query length read by the parser. Longer text is cut, so one request cannot stall the server. */
export const MAX_QUERY_CHARS = 300;
export const MAX_QUERY_WORDS = 40;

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
  ...[['kam', 'teekha'], ['kam', 'mirchi'], ['kam', 'spicy'], ['kam', 'masala']].map((w) => ({ words: w, max: 1 })),
  ...[['thoda', 'teekha'], ['thoda', 'tikha'], ['thoda', 'spicy'], ['halka', 'teekha']].map((w) => ({ words: w, min: 2, max: 3 })),
  ...[['spicy'], ['spice'], ['spiced'], ['spicey'], ['hot'], ['teekha'], ['tikha'], ['fiery'], ['mirchi']].map((w) => ({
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
  /** True when the query was longer than MAX_QUERY_CHARS or MAX_QUERY_WORDS and the rest was ignored. */
  truncated: boolean;
  /** Pieces of the query that could not be read (emoji, an unknown script). Reported, never silently dropped. */
  unreadable: string[];
  /** Number of readable words in the query (0 for an emoji-only query). */
  readableWords: number;
}

export interface QueryVocabulary {
  /** Canonical tokens from dish names and cuisines. */
  food: ReadonlySet<string>;
  /** Restaurant name stems, e.g. "spice house". */
  nameStems: ReadonlySet<string>;
  /** Every word used in restaurant names (without numbers). */
  nameWords: ReadonlySet<string>;
  /** Last words of restaurant name stems ("house", "junction", "co"). */
  nameSuffixes: ReadonlySet<string>;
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

/**
 * Closest known food word for a typo ("chiken" -> "chicken"), or null. Words
 * of five letters or fewer are never guessed: at that length one edit turns
 * ordinary words into dishes ("halka" -> "hakka").
 */
export function fuzzyFood(word: string, food: ReadonlySet<string>): string | null {
  if (word.length < 6) return null;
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
  // 2. A name with a typo, followed by its number ("spise house 64",
  //    "spice hut 7", "junction 7"). The word just before the number must be a
  //    name suffix ("house", "junction") or a near typo of one ("hut"), never a
  //    food, filler or request word: "royal biryani 2", "spice level 2",
  //    "dosa between 200" and "tiffin 2" stay food searches.
  const plain = (w: string | undefined): w is string =>
    w !== undefined && !FILLER.has(w) && !NUMBER.test(w) && !NOT_NAME_WORDS.has(w) && !vocab.food.has(canonicalToken(w));
  const suffixTypo = (w: string) =>
    w.length >= 3 && [...vocab.nameSuffixes].some((x) => x.length >= 3 && editDistance(w, x) <= (w.length >= 6 ? 2 : 1));
  for (let i = 1; i < ws.length; i++) {
    if (!NUMBER.test(ws[i]!)) continue;
    const last = ws[i - 1]!;
    const prev = i >= 2 ? ws[i - 2] : undefined;
    let stem: string[] | null = null;
    if (vocab.nameSuffixes.has(last)) {
      stem = (prev !== undefined && vocab.nameWords.has(prev) && !vocab.nameSuffixes.has(prev)) || plain(prev) ? [prev!, last] : [last];
    } else if (plain(last) && !vocab.nameWords.has(last) && suffixTypo(last) && prev !== undefined && vocab.nameWords.has(prev)) {
      stem = [prev, last];
    }
    if (!stem) continue;
    const start = i - stem.length;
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
    truncated: false,
    unreadable: [],
    readableWords: 0,
  };
  if (!query?.trim()) return parsed;
  const original = query;
  const readable = readableQuery(query.slice(0, MAX_QUERY_CHARS * 2));
  parsed.unreadable = readable.unreadable.slice(0, 10);
  query = readable.text;
  let all = words(query.slice(0, MAX_QUERY_CHARS));
  parsed.readableWords = all.length;
  if (original.length > MAX_QUERY_CHARS * 2) parsed.truncated = true;
  if (query.length > MAX_QUERY_CHARS || all.length > MAX_QUERY_WORDS) {
    parsed.truncated = true;
    // Drop a word the character cut may have split.
    if (query.length > MAX_QUERY_CHARS && /[\p{L}\p{N}]/u.test(query[MAX_QUERY_CHARS] ?? '')) all = all.slice(0, -1);
    all = all.slice(0, MAX_QUERY_WORDS);
  }
  const detected = detectName(all, vocab);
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

  /** Index of a trailing Hindi negation after position i ("peanut bilkul nahi"), or -1. */
  const negatedAfter = (i: number): number => {
    let j = i + 1;
    while (j < ws.length && NEGATION_GAP.has(ws[j]!)) j++;
    if (j >= ws.length) return -1;
    if (POST_NEGATIONS.has(ws[j]!)) return j;
    return ws[j] === 'bina' && ws[j - 1] === 'ke' ? j : -1;
  };
  const isLevel = (w: string | undefined) => w !== undefined && NUMBER.test(w) && Number(w) <= 5;

  for (let i = 0; i < ws.length; i++) {
    const w = ws[i]!;
    // An explicit level: "spice level 2", "spice 3 or less", "spice level 4 or more", "spice under 3".
    if (SPICE_LEVEL_WORDS.has(w)) {
      let j = i + 1;
      if (ws[j] === 'level' || ws[j] === 'levels') j++;
      if (ws[j] === 'of' || ws[j] === 'is') j++;
      let bound: 'max' | 'min' | null = null;
      if (ws[j] !== undefined && OR_LESS.has(ws[j]!) && isLevel(ws[j + 1])) {
        bound = 'max';
        j++;
        if (ws[j] === 'than') j++;
      }
      if (isLevel(ws[j])) {
        const n = Number(ws[j]);
        let k = j + 1;
        if (ws[k] === '5' && n <= 5) k++; // "3/5" becomes "3 5".
        if (!bound && (ws[k] === 'or' || ws[k] === 'and') && ws[k + 1] !== undefined) {
          if (OR_LESS.has(ws[k + 1]!) || OR_MORE.has(ws[k + 1]!)) {
            bound = OR_LESS.has(ws[k + 1]!) ? 'max' : 'min';
            k += 2;
          }
        } else if (!bound && ws[k] !== undefined && (OR_MORE.has(ws[k]!) || ws[k] === 'tak')) {
          bound = ws[k] === 'tak' ? 'max' : 'min';
          k++;
        }
        if (bound !== 'min') parsed.maxSpice = minOf(parsed.maxSpice, n);
        if (bound !== 'max') parsed.minSpice = maxOf(parsed.minSpice, n);
        i = k - 1;
        continue;
      }
    }
    // Spice words and phrases.
    const spice = SPICE_PHRASES.find((p) => startsWith(ws, i, p.words));
    if (spice) {
      const end = i + spice.words.length - 1;
      const neg = negatedAfter(end);
      if (neg >= 0 && spice.min !== undefined) {
        // "teekha nahi": not spicy.
        parsed.maxSpice = minOf(parsed.maxSpice, 1);
        i = neg;
        continue;
      }
      if (spice.min !== undefined) parsed.minSpice = maxOf(parsed.minSpice, spice.min);
      if (spice.max !== undefined) parsed.maxSpice = minOf(parsed.maxSpice, spice.max);
      if (spice.relaxable) parsed.spicyRelaxable = true;
      i = end;
      continue;
    }
    // Price range: "between 200 and 300" keeps the upper bound (there is no minimum price filter).
    if (w === 'between' && NUMBER.test(ws[i + 1] ?? '') && (ws[i + 2] === 'and' || ws[i + 2] === 'to') && NUMBER.test(ws[i + 3] ?? '')) {
      const n = Math.max(Number(ws[i + 1]), Number(ws[i + 3]));
      if (ws[i + 4] !== undefined && MINUTE_WORDS.has(ws[i + 4]!)) {
        parsed.maxEta = minOf(parsed.maxEta, n);
        i += 4;
      } else {
        parsed.maxPrice = minOf(parsed.maxPrice, n);
        i += 3 + (ws[i + 4] !== undefined && RUPEE_WORDS.has(ws[i + 4]!) ? 1 : 0);
      }
      continue;
    }
    // Hindi limits after the number: "300 ke andar", "300 se kam", "30 minute mein".
    if (NUMBER.test(w)) {
      let j = i + 1;
      if (ws[j] !== undefined && RUPEE_WORDS.has(ws[j]!)) j++;
      if (ws[j] === 'ke' || ws[j] === 'se') j++;
      if (ws[j] !== undefined && POST_LIMIT.has(ws[j]!)) {
        parsed.maxPrice = minOf(parsed.maxPrice, Number(w));
        i = j;
        continue;
      }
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
    const neg = negatedAfter(i);
    if (neg >= 0) {
      addNegative(w);
      i = neg;
      continue;
    }
    addPositive(w);
  }
  parsed.terms = [...new Set(parsed.terms)];
  parsed.excludeTerms = [...new Set(parsed.excludeTerms)];
  parsed.extraAllergens = [...new Set(parsed.extraAllergens)];
  return parsed;
}
