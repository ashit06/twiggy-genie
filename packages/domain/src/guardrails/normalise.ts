import {
  ALLERGENS,
  CITIES,
  DIETS,
  warning,
  type Allergen,
  type City,
  type Diet,
  type NormalisedAllergens,
  type Warning,
} from '@twiggy/contracts';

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

const ALLERGEN_SYNONYMS: Readonly<Record<string, readonly Allergen[]>> = {
  // canonical names ("tree_nut" cleans to "tree nut")
  dairy: ['dairy'],
  gluten: ['gluten'],
  soy: ['soy'],
  peanut: ['peanut'],
  'tree nut': ['tree_nut'],
  egg: ['egg'],
  shellfish: ['shellfish'],
  // LLD 7
  milk: ['dairy'],
  lactose: ['dairy'],
  cheese: ['dairy'],
  paneer: ['dairy'],
  wheat: ['gluten'],
  maida: ['gluten'],
  soya: ['soy'],
  soybean: ['soy'],
  groundnut: ['peanut'],
  moongphali: ['peanut'],
  peanuts: ['peanut'],
  cashew: ['tree_nut'],
  almond: ['tree_nut'],
  kaju: ['tree_nut'],
  badam: ['tree_nut'],
  'tree nuts': ['tree_nut'],
  nuts: ['peanut', 'tree_nut'],
  prawn: ['shellfish'],
  shrimp: ['shellfish'],
  crab: ['shellfish'],
  seafood: ['shellfish'],
  eggs: ['egg'],
  anda: ['egg'],
  // Extra words that clearly name the same allergen. Each one only ever adds
  // a block, so the list errs on the safe side.
  nut: ['peanut', 'tree_nut'],
  butter: ['dairy'],
  ghee: ['dairy'],
  curd: ['dairy'],
  dahi: ['dairy'],
  cream: ['dairy'],
  yogurt: ['dairy'],
  yoghurt: ['dairy'],
  khoya: ['dairy'],
  atta: ['gluten'],
  rava: ['gluten'],
  sooji: ['gluten'],
  suji: ['gluten'],
  semolina: ['gluten'],
  'soya bean': ['soy'],
  'soy bean': ['soy'],
  tofu: ['soy'],
  mungfali: ['peanut'],
  'monkey nut': ['peanut'],
  walnut: ['tree_nut'],
  pistachio: ['tree_nut'],
  pista: ['tree_nut'],
  akhrot: ['tree_nut'],
  hazelnut: ['tree_nut'],
  pecan: ['tree_nut'],
  'brazil nut': ['tree_nut'],
  macadamia: ['tree_nut'],
  lobster: ['shellfish'],
  jhinga: ['shellfish'],
  crustacean: ['shellfish'],
  ande: ['egg'],
};

/** Words that do not name an allergen: "peanut allergy", "lactose intolerant", "gluten-free". */
const FILLER = new Set([
  'allergy',
  'allergies',
  'allergic',
  'allergen',
  'allergens',
  'to',
  'intolerance',
  'intolerant',
  'free',
  'no',
  'sensitive',
  'sensitivity',
  'products',
  'product',
  'based',
]);

/** Inputs that mean "nothing". */
const NOTHING = new Set(['', 'none', 'no', 'nil', 'na', 'n/a', 'nothing', 'no allergies', 'no allergy', 'not applicable']);

/** Phrases that also add a custom, name-matched allergen (LLD 7: seafood adds fish). */
const ALSO_CUSTOM: Readonly<Record<string, string>> = { seafood: 'fish' };

/** Custom terms shorter than this would match almost any dish name. */
const MIN_CUSTOM_LENGTH = 2;

/** The same key without spaces, so "shell fish", "tree nut" and "treenut" meet. */
function compact(key: string): string {
  return key.replace(/[^\p{L}\p{N}]+/gu, '');
}

const COMPACT_SYNONYMS: ReadonlyMap<string, readonly Allergen[]> = (() => {
  const m = new Map<string, Allergen[]>();
  for (const [k, v] of Object.entries(ALLERGEN_SYNONYMS)) {
    const c = compact(k);
    m.set(c, [...new Set([...(m.get(c) ?? []), ...v])]);
  }
  return m;
})();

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

function lookup(key: string): readonly Allergen[] | undefined {
  for (const form of singularForms(key)) {
    const hit = ALLERGEN_SYNONYMS[form] ?? COMPACT_SYNONYMS.get(compact(form));
    if (hit) return hit;
  }
  return undefined;
}

function stripFiller(key: string): string {
  return key
    .split(' ')
    .filter((w) => !FILLER.has(w))
    .join(' ');
}

/** Split one entry such as "peanut, dairy" or "milk and eggs" into phrases. */
function splitPhrases(raw: string): string[] {
  return raw
    .split(/[,;/&+|\n]|\band\b/i)
    .map(cleanWord)
    .filter((p) => p.length > 0);
}

function normaliseOne(phrase: string, allergens: Set<Allergen>, custom: Set<string>): void {
  if (NOTHING.has(phrase)) return;
  const key = stripFiller(phrase) || phrase;
  if (NOTHING.has(key)) return;
  const mapped = lookup(key);
  if (mapped) {
    for (const a of mapped) allergens.add(a);
    const extra = ALSO_CUSTOM[key];
    if (extra) custom.add(extra);
    return;
  }
  // Unknown phrase. Map any word (or pair of words) we know, so "peanut
  // butter cookies" still blocks peanut, then keep the phrase as custom: we
  // cannot prove we understood all of it.
  const words = key.split(' ');
  for (let i = 0; i < words.length; i++) {
    const one = lookup(words[i]!);
    if (one) one.forEach((a) => allergens.add(a));
    if (i + 1 < words.length) {
      const two = lookup(`${words[i]} ${words[i + 1]}`);
      if (two) two.forEach((a) => allergens.add(a));
    }
    const extra = ALSO_CUSTOM[words[i]!];
    if (extra) custom.add(extra);
  }
  if (key.length >= MIN_CUSTOM_LENGTH) custom.add(key);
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

export function notVerifiable(custom: readonly string[]): Warning {
  return warning(
    'ALLERGEN_NOT_VERIFIABLE',
    `Checked ${custom.map((c) => `"${c}"`).join(', ')} by dish name only; the menu data cannot prove a dish is free of it.`,
    { custom: [...custom] },
  );
}

/**
 * Whether a dish name mentions a custom allergen, ignoring case, spacing and
 * plural endings ("fishes" matches Fish Fry, "sea weed" matches Seaweed Salad).
 */
export function nameMentions(dishName: string, term: string): boolean {
  const words = cleanWord(dishName).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const name = ` ${words} `;
  const nameCompact = compact(words);
  const t = cleanWord(term).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (t.length < MIN_CUSTOM_LENGTH) return false;
  for (const form of singularForms(t)) {
    if (form.length < MIN_CUSTOM_LENGTH) continue;
    if (name.includes(form)) return true;
    const c = compact(form);
    if (c.length > 3 && nameCompact.includes(c)) return true;
  }
  return false;
}
