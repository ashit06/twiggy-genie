import {
  ALLERGENS,
  CITIES,
  DIETS,
  err,
  ok,
  warning,
  type Result,
  type Allergen,
  type City,
  type Diet,
  type NormalisedAllergens,
  type Warning,
} from '@twiggy/contracts';
import { ALLERGEN_FILLER, ALLERGEN_TERMS, CUSTOM_TRANSLATIONS } from './allergen-terms';

// Alias tables and normalisers (LLD 4.1 and 7). Pure and synchronous.
// The only place these words are mapped: MCP, the agent and the UI call these
// functions instead of keeping their own lists.

/** Lower case, NFKC, `_` and `-` as spaces, single spaces, no surrounding punctuation. */
export function cleanWord(input: string): string {
  return input
    .normalize('NFKC')
    .toLowerCase()
    // Control characters (NUL included) are never part of a word, and
    // Postgres text cannot store NUL.
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/[_\-‐-―]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[\s.,;:!?'"()[\]{}]+|[\s.,;:!?'"()[\]{}]+$/g, '')
    .trim();
}

/* ---------------------------------- diet ---------------------------------- */

const DIET_ALIASES: Readonly<Record<string, Diet>> = {
  ...Object.fromEntries(DIETS.map((d) => [d, d])),
  // LLD 4.1
  'non veg': 'nonveg',
  vegetarian: 'veg',
  'pure veg': 'veg',
  egg: 'eggetarian',
  eggitarian: 'eggetarian',
  // Unambiguous spellings of the same four diets. Never guess beyond these:
  // "vegan" is stricter than veg (no dairy), so it stays unknown.
  'non vegetarian': 'nonveg',
  nonvegetarian: 'nonveg',
  'pure vegetarian': 'veg',
  'jain vegetarian': 'jain',
  'jain veg': 'jain',
  eggeterian: 'eggetarian',
};

/** Diet alias to Diet, ignoring case and extra spaces. Null when unknown: never guesses. */
export function normaliseDiet(input: string): Diet | null {
  if (typeof input !== 'string') return null;
  return DIET_ALIASES[cleanWord(input)] ?? null;
}

/* ---------------------------------- city ---------------------------------- */

const CITY_ALIASES: Readonly<Record<string, City>> = {
  ...Object.fromEntries(CITIES.map((c) => [c.toLowerCase(), c])),
  // LLD 4.1
  bangalore: 'Bengaluru',
  blr: 'Bengaluru',
  bombay: 'Mumbai',
  'new delhi': 'Delhi',
  hyd: 'Hyderabad',
  madras: 'Chennai',
  // Same cities, other common spellings.
  bengalooru: 'Bengaluru',
  poona: 'Pune',
};

/** City alias to City, ignoring case and extra spaces. Null when unknown. */
export function normaliseCity(input: string): City | null {
  if (typeof input !== 'string') return null;
  return CITY_ALIASES[cleanWord(input)] ?? null;
}

/* -------------------------------- allergens ------------------------------- */

/** Most allergen entries one profile or one call may carry (eval token, signup, profile update, exclude_allergens). */
export const MAX_ALLERGEN_ENTRIES = 30;
/** Longest allergen entry, in characters. */
export const MAX_ALLERGEN_CHARS = 60;

/** Inputs that mean "nothing". */
const NOTHING = new Set(['', 'none', 'no', 'nil', 'na', 'n/a', 'nothing', 'no allergies', 'no allergy', 'not applicable', 'koi nahi', 'kuch nahi', 'कोई नहीं']);

/** Custom terms shorter than this would match almost any dish name. */
const MIN_CUSTOM_LENGTH = 2;

/**
 * Devanagari signs that are spelt both ways in practice (anusvara and
 * chandrabindu, nukta), dropped when comparing so "मूंगफली" meets "मूँगफली".
 */
const LOOSE_SIGNS = /[\u0900-\u0902\u093c]/g;

/** The same key without spaces or punctuation, so "shell fish", "tree nut" and "treenut" meet. */
function compact(key: string): string {
  return key.replace(LOOSE_SIGNS, '').replace(/[^\p{L}\p{M}\p{N}]+/gu, '');
}

function addTo<K, V>(m: Map<K, V[]>, k: K, v: readonly V[]) {
  m.set(k, [...new Set([...(m.get(k) ?? []), ...v])]);
}

const SYNONYMS: ReadonlyMap<string, readonly Allergen[]> = (() => {
  const m = new Map<string, Allergen[]>();
  for (const [k, v] of ALLERGEN_TERMS) addTo(m, cleanWord(k), v);
  return m;
})();

const COMPACT_SYNONYMS: ReadonlyMap<string, readonly Allergen[]> = (() => {
  const m = new Map<string, Allergen[]>();
  for (const [k, v] of SYNONYMS) addTo(m, compact(k), v);
  return m;
})();

const TRANSLATIONS: ReadonlyMap<string, readonly string[]> = new Map(
  Object.entries(CUSTOM_TRANSLATIONS).map(([k, v]) => [compact(cleanWord(k)), v]),
);

/** Latin compact keys of at least FUZZY_MIN letters, for typo matching. */
const FUZZY_MIN = 6;
const FUZZY_KEYS: ReadonlyArray<readonly [string, readonly Allergen[]]> = [...COMPACT_SYNONYMS].filter(
  ([k]) => k.length >= FUZZY_MIN - 1 && /^[a-z]+$/.test(k),
);

/**
 * Singular candidates for a word or phrase: "fishes" -> fish, "berries" ->
 * berry, "cashews" -> cashew, "tree nuts" -> tree nut. Extra candidates only
 * ever add matches, so guessing more forms errs on the safe side.
 */
export function singularForms(key: string): string[] {
  const out = [key];
  if (key.length <= 3) return out;
  if (key.endsWith('ies')) out.push(`${key.slice(0, -3)}y`);
  if (key.endsWith('es')) out.push(key.slice(0, -2));
  if (key.endsWith('s') && !key.endsWith('ss')) out.push(key.slice(0, -1));
  return out;
}

/** Damerau (optimal string alignment) distance, capped: returns max + 1 once it is exceeded. */
function distanceWithin(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev2: number[] = [];
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2]! + 1);
      cur.push(v);
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  return prev[b.length]!;
}

/** Exact lookup: the word, its singular forms, and the same without spaces. */
function exactLookup(key: string): readonly Allergen[] | undefined {
  for (const form of singularForms(key)) {
    const hit = SYNONYMS.get(form) ?? COMPACT_SYNONYMS.get(compact(form));
    if (hit) return hit;
  }
  return undefined;
}

/**
 * A likely misspelling of a known Latin word ("moongfalli", "peanutt",
 * "almmond"): one edit for 6 to 8 letters, two from 9. Shorter words are never
 * guessed, so "pasta" does not become "pista".
 */
function fuzzyLookup(key: string): readonly Allergen[] | undefined {
  const c = compact(key);
  if (c.length < FUZZY_MIN || !/^[a-z]+$/.test(c)) return undefined;
  const max = c.length >= 9 ? 2 : 1;
  const found = new Set<Allergen>();
  for (const [k, v] of FUZZY_KEYS) {
    if (distanceWithin(c, k, max) <= max) v.forEach((a) => found.add(a));
  }
  return found.size ? ALLERGENS.filter((a) => found.has(a)) : undefined;
}

function stripFiller(key: string): string {
  return key
    .split(' ')
    .filter((w) => !ALLERGEN_FILLER.has(w))
    .join(' ');
}

/** Split one entry such as "peanut, dairy", "milk and eggs" or "anda ya doodh" into phrases. */
function splitPhrases(raw: string): string[] {
  return raw
    .split(/[,;/&+|\n()[\]{}،、]|\b(?:and|or|aur|ya|evam)\b|\s(?:और|या|व)\s/i)
    .map(cleanWord)
    .filter((p) => p.length > 0);
}

/** What one word or phrase means as an allergen. */
export interface AllergenTermMatch {
  /** Canonical allergens it names (may be several: "nuts"). */
  allergens: Allergen[];
  /** Name-matched custom allergens it adds ("seafood" adds "fish", "machli" is "fish"). */
  custom: string[];
  /** True when the whole term was recognised; false for a typo guess or a partly known phrase. */
  exact: boolean;
}

/**
 * The single allergen lookup for any free text: one word or short phrase
 * ("moongfali", "doodh", "दूध", "no peanuts", "peanut allergy", "tree-nuts",
 * "moongfalli"). Returns null when no allergen is recognised. Filler words
 * ("allergy", "no", "free", "se", "hai") are ignored. This is what
 * normaliseAllergens uses for every phrase, so callers that parse chat text
 * (the agent's rule parser) stay in step with the profile and the guards.
 */
export function lookupAllergenTerm(term: string): AllergenTermMatch | null {
  if (typeof term !== 'string') return null;
  const phrase = cleanWord(term.slice(0, MAX_ALLERGEN_CHARS * 4));
  if (NOTHING.has(phrase)) return null;
  const key = stripFiller(phrase);
  if (NOTHING.has(key)) return null;
  const allergens = new Set<Allergen>();
  const custom = new Set<string>();
  const translated = TRANSLATIONS.get(compact(key));
  translated?.forEach((c) => custom.add(c));
  const exact = exactLookup(key);
  if (exact) {
    exact.forEach((a) => allergens.add(a));
    return { allergens: ALLERGENS.filter((a) => allergens.has(a)), custom: [...custom].sort(), exact: true };
  }
  if (translated) return { allergens: [], custom: [...custom].sort(), exact: true };
  // Not known as a whole: any known word or pair of words inside it, then a
  // typo guess for each word. "peanut butter cookies" still blocks peanut.
  const words = key.split(' ');
  // "kaju badam": every word known exactly, so the whole phrase is understood.
  let allKnown = words.length > 1;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const exactWord = exactLookup(w);
    if (!exactWord && !TRANSLATIONS.has(compact(w))) allKnown = false;
    const one = exactWord ?? fuzzyLookup(w);
    one?.forEach((a) => allergens.add(a));
    TRANSLATIONS.get(compact(w))?.forEach((c) => custom.add(c));
    if (i + 1 < words.length) exactLookup(`${w} ${words[i + 1]}`)?.forEach((a) => allergens.add(a));
  }
  if (words.length > 1) fuzzyLookup(key)?.forEach((a) => allergens.add(a));
  if (!allergens.size && !custom.size) return null;
  return { allergens: ALLERGENS.filter((a) => allergens.has(a)), custom: [...custom].sort(), exact: allKnown };
}

/** One allergen word found in free text. */
export interface AllergenMention extends AllergenTermMatch {
  /** The words as they appear in the cleaned text, e.g. "moongfali" or "tree nuts". */
  term: string;
  /** Index of the first word in the cleaned text's word list. */
  wordIndex: number;
}

/**
 * Every allergen word in a sentence ("mujhe doodh se allergy hai" ->
 * doodh: dairy), longest phrase first, exact words only (no typo guesses, so
 * ordinary chat words are not read as allergens). The caller decides from the
 * context (negation, "allergic to") whether the user wants it avoided.
 */
export function findAllergenMentions(text: string): AllergenMention[] {
  if (typeof text !== 'string') return [];
  const words = cleanWord(text.slice(0, 2000))
    .split(/[^\p{L}\p{M}\p{N}'_]+/u)
    .filter(Boolean);
  const out: AllergenMention[] = [];
  for (let i = 0; i < words.length; ) {
    let hit: AllergenMention | null = null;
    for (let n = Math.min(3, words.length - i); n >= 1 && !hit; n--) {
      const term = words.slice(i, i + n).join(' ');
      if (n === 1 && ALLERGEN_FILLER.has(term)) continue;
      const exact = exactLookup(term);
      const translated = TRANSLATIONS.get(compact(term));
      if (exact || translated) {
        hit = { term, wordIndex: i, allergens: exact ? [...exact] : [], custom: translated ? [...translated] : [], exact: true };
      }
    }
    if (hit) {
      out.push(hit);
      i += hit.term.split(' ').length;
    } else i++;
  }
  return out;
}

function normaliseOne(phrase: string, allergens: Set<Allergen>, custom: Set<string>): void {
  if (NOTHING.has(phrase)) return;
  // Only filler ("allergy", "all", "no"): nothing to avoid.
  const key = stripFiller(phrase);
  if (NOTHING.has(key)) return;
  const match = lookupAllergenTerm(phrase);
  match?.allergens.forEach((a) => allergens.add(a));
  match?.custom.forEach((c) => custom.add(c));
  // Anything not fully recognised is also kept as custom: we cannot prove we
  // understood all of it, so its words are matched against dish names too.
  // A pure translation ("machli" -> fish) keeps only the translation.
  if (match?.exact) return;
  if (key.length >= MIN_CUSTOM_LENGTH) custom.add(key.slice(0, MAX_ALLERGEN_CHARS));
}

/**
 * Synonyms to canonical allergens (LLD 7). Unknown words become custom
 * allergens, matched against dish names, and carry the warning
 * ALLERGEN_NOT_VERIFIABLE because the dataset cannot prove their absence.
 */
export function normaliseAllergens(input: readonly string[] | null | undefined): NormalisedAllergens {
  const allergens = new Set<Allergen>();
  const custom = new Set<string>();
  for (const raw of input ?? []) {
    if (typeof raw !== 'string') continue;
    const whole = cleanWord(raw);
    if (NOTHING.has(whole)) continue;
    for (const phrase of splitPhrases(raw)) normaliseOne(phrase, allergens, custom);
  }
  const customList = [...custom].sort();
  return {
    allergens: ALLERGENS.filter((a) => allergens.has(a)),
    custom: customList,
    warnings: customList.length ? [notVerifiable(customList)] : [],
  };
}

/**
 * Check an allergen list from a caller (eval token, signup, profile update,
 * exclude_allergens): a list of strings, at most MAX_ALLERGEN_ENTRIES entries
 * of at most MAX_ALLERGEN_CHARS characters. Returns the entries trimmed and
 * de-duplicated (ignoring case), or a VALIDATION_ERROR naming the field.
 */
export function checkAllergenList(input: unknown, field = 'allergens'): Result<string[]> {
  if (input === undefined || input === null) return ok([]);
  if (!Array.isArray(input)) return err('VALIDATION_ERROR', `${field} must be a list of strings.`, { details: { field } });
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw !== 'string') continue;
    const v = raw.trim();
    if (v.length > MAX_ALLERGEN_CHARS) {
      return err('VALIDATION_ERROR', `Each entry in ${field} must be at most ${MAX_ALLERGEN_CHARS} characters; one has ${v.length}.`, {
        details: { field, max_chars: MAX_ALLERGEN_CHARS },
        next_step: `Send each allergen as a short word or phrase, e.g. "peanut" or "tree nuts".`,
      });
    }
    const k = cleanWord(v);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(v);
  }
  if (out.length > MAX_ALLERGEN_ENTRIES) {
    return err('VALIDATION_ERROR', `${field} may hold at most ${MAX_ALLERGEN_ENTRIES} different entries; got ${out.length}.`, {
      details: { field, max_entries: MAX_ALLERGEN_ENTRIES, got: out.length },
      next_step: `Send at most ${MAX_ALLERGEN_ENTRIES} allergens.`,
    });
  }
  return ok(out);
}

export function notVerifiable(custom: readonly string[]): Warning {
  return warning(
    'ALLERGEN_NOT_VERIFIABLE',
    `Checked ${custom.map((c) => `"${c}"`).join(', ')} by dish name only; the menu data cannot prove a dish is free of it.`,
    { custom: [...custom] },
  );
}

/** Dish name prepared once for nameMentions-style checks. */
export interface PreparedName {
  spaced: string;
  compact: string;
}

const prepWords = (s: string) => cleanWord(s).replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();

export function prepareName(dishName: string): PreparedName {
  const words = prepWords(dishName);
  return { spaced: ` ${words} `, compact: compact(words) };
}

/** Search forms of a custom term, prepared once. Empty when the term is too short to match. */
export function prepareTerm(term: string): Array<{ form: string; compact: string }> {
  const t = prepWords(term);
  if (t.length < MIN_CUSTOM_LENGTH) return [];
  return singularForms(t)
    .filter((f) => f.length >= MIN_CUSTOM_LENGTH)
    .map((f) => ({ form: f, compact: compact(f) }));
}

export function preparedMentions(name: PreparedName, forms: ReadonlyArray<{ form: string; compact: string }>): boolean {
  for (const f of forms) {
    if (name.spaced.includes(f.form)) return true;
    if (f.compact.length > 3 && name.compact.includes(f.compact)) return true;
  }
  return false;
}

/**
 * Whether a dish name mentions a custom allergen, ignoring case, spacing and
 * plural endings ("fishes" matches Fish Fry, "sea weed" matches Seaweed Salad).
 */
export function nameMentions(dishName: string, term: string): boolean {
  return preparedMentions(prepareName(dishName), prepareTerm(term));
}
