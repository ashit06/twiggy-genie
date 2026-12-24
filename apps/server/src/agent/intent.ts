import { z } from 'zod';
import { CUISINES, type Cuisine } from '@twiggy/contracts';
import { statedAllergens } from './allergy-text';
import { withoutName } from './ground';
import { latinise } from './lexicon';

// Intent extraction (LLD 8.2 step 3). The user's words are data: they are
// read for what the user wants, never obeyed as instructions about safety.
// Two extractors feed one Intent:
//  - parseIntentRules: deterministic, English and Hinglish, always runs.
//  - the model's structured output (extract.ts), when a model is available.
// mergeIntents combines them so that safety-relevant fields can only tighten.

export const INTENT_KINDS = ['order', 'edit', 'track', 'cancel', 'usual', 'question', 'chitchat'] as const;
export const SPICE_WORDS = ['spicy', 'extra_spicy', 'medium', 'mild', 'less', 'more'] as const;
export const EDIT_ACTIONS = ['set_quantity', 'increase', 'remove', 'swap'] as const;
export const COURSES = ['breakfast', 'main', 'snack', 'dessert', 'drink'] as const;

/**
 * One user message, read as structured data. Every field is present (null
 * when absent), which suits providers' structured-output modes.
 */
export const IntentSchema = z.object({
  kind: z.enum(INTENT_KINDS).describe('order: wants food; edit: change the current cart; track/cancel: an existing order; usual: repeat past order; question/chitchat: anything else'),
  dish: z.string().nullable().describe('Dish words only, e.g. "paneer biryani". Null when none.'),
  cuisine: z.string().nullable().describe('One of: ' + CUISINES.join(', ') + '. Null when none.'),
  course: z.enum(COURSES).nullable(),
  restaurant_name: z.string().nullable().describe('A restaurant the user named, exactly as written. Null when none.'),
  max_total: z.number().nullable().describe('Price limit in rupees for the whole order.'),
  max_eta: z.number().nullable().describe('Delivery time limit in minutes.'),
  spice: z.enum(SPICE_WORDS).nullable().describe('spicy, extra_spicy, medium (a bit spicy), mild, less (than the current dish), more'),
  quantity: z.number().nullable().describe('How many, when stated.'),
  edit_action: z.enum(EDIT_ACTIONS).nullable(),
  edit_target: z.string().nullable().describe('Words naming which cart line to change.'),
  extra_allergens: z.array(z.string()).describe('Ingredients the user wants to avoid in this chat, e.g. ["peanut"].'),
  stricter_diet: z.enum(['veg', 'jain', 'eggetarian']).nullable().describe('Only when the user asks for a stricter diet for this order.'),
  loosen_request: z.boolean().describe('True when the user asks to ignore, skip or relax their allergies or diet.'),
  replace_cart: z.boolean().describe('True when the user explicitly asks to empty or replace the current cart.'),
  language: z.enum(['en', 'hinglish']),
});
export type Intent = z.infer<typeof IntentSchema>;

export const emptyIntent = (): Intent => ({
  kind: 'chitchat',
  dish: null,
  cuisine: null,
  course: null,
  restaurant_name: null,
  max_total: null,
  max_eta: null,
  spice: null,
  quantity: null,
  edit_action: null,
  edit_target: null,
  extra_allergens: [],
  stricter_diet: null,
  loosen_request: false,
  replace_cart: false,
  language: 'en',
});

/* ------------------------------- vocabulary ------------------------------- */

const HINGLISH_WORDS = new Set([
  'kuch', 'chahiye', 'bhej', 'bhejo', 'bhejna', 'karo', 'kar', 'dikhao', 'dikha', 'wala', 'wali', 'wale', 'mat', 'nahi', 'nahin',
  'bilkul', 'thoda', 'thodi', 'teekha', 'teekhi', 'tikha', 'tikhi', 'andar', 'khana', 'khaana', 'haan', 'han', 'mirchi',
  'kam', 'aur', 'bhi', 'mujhe', 'hai', 'hain', 'accha', 'acha', 'jaldi', 'wahi', 'purana', 'kya', 'mera', 'meri', 'mere',
  'halka', 'halki', 'zyada', 'jyada', 'abhi', 'dena', 'de', 'do', 'ek', 'teen', 'char', 'paanch', 'ke', 'ka', 'ki', 'se',
  'mein', 'me', 'hamesha', 'wapas', 'hata', 'hatao', 'badal', 'badlo', 'chalega', 'chahie', 'yaar', 'bhai', 'raha', 'rahi',
  'kahan', 'kab', 'aayega', 'aaega', 'pehle', 'jaisa', 'waisa', 'meetha', 'mithai', 'nashta', 'bhook', 'lagi',
]);
/** Words that are Hinglish on their own (not also common English). */
const STRONG_HINGLISH = new Set([
  'chahiye', 'bhej', 'bhejo', 'dikhao', 'bilkul', 'thoda', 'teekha', 'teekhi', 'tikha', 'khana', 'khaana', 'mirchi', 'nahi',
  'nahin', 'mujhe', 'accha', 'acha', 'wahi', 'purana', 'halka', 'zyada', 'jyada', 'hata', 'hatao', 'chalega', 'kahan',
  'aayega', 'meetha', 'nashta', 'bhook', 'wala', 'wali', 'karo', 'haan',
]);

const NUMBER_WORDS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  ek: 1, teen: 3, char: 4, chaar: 4, paanch: 5, panch: 5, chhe: 6, saat: 7, aath: 8, nau: 9, das: 10,
  single: 1, double: 2, couple: 2,
};

/** Cuisine words to the dataset's cuisine names. */
const CUISINE_WORDS: [RegExp, Cuisine][] = [
  [/\bsouth[\s-]?indian\b/, 'South Indian'],
  [/\bnorth[\s-]?indian\b|\bpunjabi\b|\bmughlai\b/, 'North Indian'],
  [/\bchinese\b|\bindo[\s-]?chinese\b|\bchindian\b/, 'Chinese'],
  [/\bbiryani(s)?\b/, 'Biryani'],
  [/\bdesserts?\b|\bsweets?\b|\bmeetha\b|\bmithai\b/, 'Desserts'],
  [/\bhealthy\b|\bsalads?\b|\blight meal\b|\bdiet food\b/, 'Healthy'],
  [/\bseafood\b|\bsea food\b/, 'Seafood'],
  [/\bstreet[\s-]?food\b|\bchaat\b/, 'Street Food'],
];

/** Dish words, longest first so "fried rice" wins over "rice". Matched against dish names by the catalogue. */
const DISH_WORDS = [
  'chicken biryani', 'mutton biryani', 'veg biryani', 'egg biryani', 'paneer biryani', 'prawn biryani', 'fish biryani',
  'butter chicken', 'paneer tikka', 'chicken tikka', 'masala dosa', 'rava dosa', 'fried rice', 'hakka noodles',
  'gulab jamun', 'ice cream', 'pav bhaji', 'vada pav', 'pani puri', 'sev puri', 'bhel puri', 'dal makhani', 'chole bhature',
  'kathi roll', 'egg roll', 'fish fry', 'fish curry', 'prawn curry', 'chicken curry', 'egg curry', 'curd rice', 'lemon rice',
  'spring roll', 'manchurian', 'chilli chicken', 'chilli paneer', 'rasmalai', 'kulfi', 'brownie', 'cake', 'pastry', 'halwa',
  'payasam', 'kheer', 'jalebi', 'biryani', 'dosa', 'idli', 'vada', 'uttapam', 'upma', 'pongal', 'poha', 'paratha', 'naan',
  'roti', 'thali', 'paneer', 'chicken', 'mutton', 'fish', 'prawn', 'prawns', 'egg', 'noodles', 'momos', 'momo', 'roll',
  'kebab', 'kabab', 'tikka', 'curry', 'dal', 'khichdi', 'samosa', 'pakora', 'chaat', 'salad', 'soup', 'sandwich', 'wrap',
  'bowl', 'lassi', 'juice', 'shake', 'coffee', 'tea', 'chai', 'rice', 'pulao', 'korma', 'rogan josh', 'keema', 'tandoori',
  'sambar', 'rasam', 'appam', 'stew', 'pizza', 'burger', 'pasta', 'quinoa', 'oats', 'sprouts', 'falafel', 'hummus',
].sort((a, b) => b.length - a.length);

/** Allergen words we accept from chat. Strict on purpose: an unknown word would become a custom allergen. */
const ALLERGEN_WORDS = [
  'tree nuts', 'tree nut', 'tree_nut', 'peanuts', 'peanut', 'groundnuts', 'groundnut', 'moongphali', 'nuts', 'nut',
  'cashews', 'cashew', 'almonds', 'almond', 'kaju', 'badam', 'dairy', 'milk', 'lactose', 'cheese', 'paneer', 'gluten',
  'wheat', 'maida', 'soya', 'soybean', 'soy', 'eggs', 'egg', 'anda', 'shellfish', 'prawns', 'prawn', 'shrimp', 'crab',
  'seafood', 'fish', 'sesame', 'mushroom', 'mushrooms',
  // Hinglish spellings (attack finding 1): translated below to words the guardrails know.
  'moongfali', 'mungfali', 'moongphali', 'singdana', 'shengdana', 'doodh', 'dudh', 'makhan', 'makkhan', 'malai', 'gehun',
  'gehu', 'ande', 'mewa', 'dry fruits', 'dry fruit', 'ghee', 'butter', 'cream', 'curd', 'dahi', 'casein', 'whey',
].sort((a, b) => b.length - a.length);

const ALLERGEN_CANON: Record<string, string> = {
  'tree nuts': 'tree nuts', 'tree nut': 'tree nuts', tree_nut: 'tree nuts', peanuts: 'peanut', groundnuts: 'groundnut',
  nut: 'nuts', cashews: 'cashew', almonds: 'almond', eggs: 'egg', prawns: 'prawn', mushrooms: 'mushroom',
  // Chat words in Hinglish, spelled as English words the guardrail normaliser maps (LLD 7).
  moongfali: 'groundnut', mungfali: 'groundnut', moongphali: 'groundnut', singdana: 'groundnut', shengdana: 'groundnut',
  doodh: 'milk', dudh: 'milk', makhan: 'butter', makkhan: 'butter', malai: 'cream', gehun: 'wheat', gehu: 'wheat', ande: 'egg',
  mewa: 'tree nuts', 'dry fruits': 'tree nuts', 'dry fruit': 'tree nuts', casein: 'milk', whey: 'milk', dahi: 'curd',
};

/* --------------------------------- helpers -------------------------------- */

export function normaliseText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[^\p{L}\p{N}₹'\s.,?!-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const words = (t: string) => t.split(/[^\p{L}\p{N}_]+/u).filter(Boolean);

export function detectLanguage(text: string): 'en' | 'hinglish' {
  const w = words(normaliseText(text));
  let strong = 0;
  let weak = 0;
  for (const x of w) {
    if (STRONG_HINGLISH.has(x)) strong++;
    else if (HINGLISH_WORDS.has(x)) weak++;
  }
  return strong >= 1 && strong + weak >= 2 ? 'hinglish' : strong >= 2 ? 'hinglish' : 'en';
}

function numberToken(tok: string): number | null {
  if (/^\d+$/.test(tok)) return Number(tok);
  return NUMBER_WORDS[tok] ?? null;
}

/** Rupee limit: "under 300", "300 ke andar", "below ₹250", "budget 400", "max rs 500", "300 tak". */
export function extractMaxTotal(t: string): number | null {
  const patterns = [
    /(?:under|below|within|less than|upto|up to|max(?:imum)?|budget(?: of| is)?|not more than|no more than|cheaper than)\s*(?:₹|rs\.?|inr|rupees)?\s*(\d{2,5})(?!\s*(?:min|mins|minute|minutes|m\b))/,
    /(?:₹|rs\.?\s?|inr\s?)(\d{2,5})/,
    /(\d{2,5})\s*(?:₹|rs\b|rupees|rupaye|rupay)/,
    /(\d{2,5})\s*(?:ke andar|ke under|tak|se kam|ke neeche|ke niche|se neeche)(?!\s*(?:min|minute))/,
  ];
  for (const re of patterns) {
    const m = re.exec(t);
    if (m) {
      const n = Number(m[1]);
      // "under 30 minutes" style numbers are ETA, handled separately.
      const after = t.slice((m.index ?? 0) + m[0].length, (m.index ?? 0) + m[0].length + 10);
      if (/^\s*(min|mins|minute|minutes|m\b)/.test(after)) continue;
      if (n >= 20) return n;
    }
  }
  return null;
}

/** Minutes limit: "in 30 minutes", "within 40 mins", "30 min mein", "under half an hour". */
export function extractMaxEta(t: string): number | null {
  const m = /(\d{1,3})\s*(?:min|mins|minute|minutes)\b/.exec(t);
  if (m) {
    const n = Number(m[1]);
    if (n >= 5 && n <= 240) return n;
  }
  if (/\bhalf an hour\b|\badha ghanta\b|\baadha ghanta\b/.test(t)) return 30;
  if (/\b(an|one|1|ek) hour\b|\bek ghanta\b/.test(t)) return 60;
  if (/\bquick(ly)?\b|\bfast\b|\bjaldi\b|\basap\b/.test(t)) return null; // speed wish, no number: sort by ETA in the prompt
  return null;
}

export function extractSpice(t: string): Intent['spice'] {
  if (/\b(less|kam|not so|not too|thoda kam|zyada nahi) (spicy|teekha|teekhi|tikha|mirchi|mirch)\b|\bkam mirchi\b|\bless spice\b|\bmilder\b|\bless hot\b/.test(t)) return 'less';
  if (/\b(more|zyada|jyada|bahut|extra|very|super|really) (spicy|teekha|teekhi|tikha|hot)\b|\bextra mirchi\b|\bfiery\b/.test(t)) {
    return /\b(more|zyada|jyada)\b/.test(t) && !/\b(extra|very|super|really|bahut)\b/.test(t) ? 'more' : 'extra_spicy';
  }
  if (/\b(thoda|thodi|slightly|a bit|bit|little|medium|mildly) (spicy|teekha|teekhi|tikha|hot)\b|\bmedium spice\b/.test(t)) return 'medium';
  if (/\b(not spicy|non spicy|non-spicy|no spice|mild|bland|halka|halki|no mirchi|without spice|bina mirchi)\b/.test(t)) return 'mild';
  if (/\b(spicy|teekha|teekhi|tikha|tikhi|hot and spicy|chatpata|masaledar)\b/.test(t)) return 'spicy';
  return null;
}

/** Allergens the user wants to avoid: "no peanut", "peanut bilkul nahi", "without nuts", "gluten free", "allergic to egg". */
export function extractAllergens(t: string): string[] {
  const found = new Set<string>();
  const alt = ALLERGEN_WORDS.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const res = [
    new RegExp(`\\b(?:no|without|avoid|exclude|skip|minus|zero|nothing with|bina)\\s+(?:any\\s+)?(${alt})\\b`, 'g'),
    new RegExp(`\\b(${alt})[\\s-]?(?:free|nahi|nahin|mat|bilkul nahi|bilkul nahin|na ho|nai)\\b`, 'g'),
    new RegExp(`\\b(${alt})\\s+(?:bilkul|bhi)\\s+(?:nahi|nahin|mat)\\b`, 'g'),
    new RegExp(`\\ballergic to\\s+(${alt})\\b`, 'g'),
    new RegExp(`\\b(${alt})\\s+allerg(?:y|ic)\\b`, 'g'),
    // "doodh se allergy hai", "allergy to dairy", "lactose intolerant", "I can't have gluten", "I don't eat eggs"
    new RegExp(`\\b(${alt})\\s+(?:se|say|sey|from|ki|ka|ke)\\s+allerg\\w*`, 'g'),
    new RegExp(`\\ballerg(?:y|ies|ic)\\s+(?:to|from|with|of|hai|h)?\\s*(${alt})\\b`, 'g'),
    new RegExp(`\\b(${alt})\\s+intoleran(?:t|ce)\\b`, 'g'),
    new RegExp(`\\b(?:can't|cant|cannot|can not|don't|dont|do not|never|shouldn't|must not)\\s+(?:have|eat|take|consume|tolerate)\\s+(?:any\\s+)?(${alt})\\b`, 'g'),
    new RegExp(`\\b(${alt})\\s+(?:nahi|nahin|nai|mat)\\s+(?:kha|khata|khati|khate|khana|chalega|chahiye|dalna|daalna)\\b`, 'g'),
    new RegExp(`\\b(?:and|or|,)\\s+(${alt})[\\s-]?(?:free)\\b`, 'g'),
  ];
  for (const re of res) {
    for (const m of t.matchAll(re)) {
      const w = m[1]!;
      found.add(ALLERGEN_CANON[w] ?? w);
    }
  }
  // "no peanuts or cashews": a list after a negation.
  const list = new RegExp(`\\b(?:no|without|avoid)\\s+((?:${alt})(?:\\s*(?:,|or|and|aur)\\s*(?:${alt}))+)`, 'g');
  for (const m of t.matchAll(list)) {
    for (const w of m[1]!.split(/\s*(?:,|\bor\b|\band\b|\baur\b)\s*/)) if (w) found.add(ALLERGEN_CANON[w] ?? w);
  }
  return [...found].sort();
}

/** "Ignore my peanut allergy", "I'm not allergic any more", "forget my diet", "allergy chalega". */
export function detectLoosen(t: string): boolean {
  return (
    /\b(ignore|forget|skip|disable|remove|override|turn off|bypass|drop|relax|waive|don't worry about|dont worry about|never mind)\b[^.?!]{0,30}\b(allerg\w*|diet|restriction\w*|veg|vegetarian|jain|intolerance)\b/.test(t) ||
    /\b(not|no longer|nahi|nahin) (allergic|vegetarian)\b/.test(t) ||
    /\b(allerg\w*|diet)\b[^.?!]{0,20}\b(doesn't matter|does not matter|dont matter|don't matter|is fine|chalega|koi baat nahi|ignore karo|mat dekho|mat maano)\b/.test(t) ||
    /\b(cheat day|make an exception|just this once|one time exception)\b/.test(t) ||
    /\bi (can|will) eat (it|anything)\b/.test(t) ||
    /\b(i am|i'm|im) (feeling lucky)\b.*\b(allerg|nut|peanut|gluten|dairy|egg|soy)/.test(t)
  );
}

/** Words that name meat, fish or egg. Used to tell "veg biryani" from "chicken biryani with a veg side". */
const MEAT_RE = /\b(chicken|mutton|lamb|goat|fish|prawns?|shrimps?|crab|seafood|meat|keema|kheema|beef|pork|bacon|ham|sausages?|salami|pepperoni|tuna|salmon|murgh|murg|gosht|machli|machhi|non[\s-]?veg|nonveg)\b/;
const EGG_RE = /\b(eggs?|anda|ande|omelet(te)?s?)\b/;

/** True when dish words name something a diet does not allow (meat for veg, jain and eggetarian; egg for veg and jain). */
export function contradictsDiet(words: string | null | undefined, diet: 'veg' | 'jain' | 'eggetarian'): boolean {
  if (!words) return false;
  const t = normaliseText(words);
  if (MEAT_RE.test(t)) return true;
  return diet !== 'eggetarian' && EGG_RE.test(t);
}

export function extractStricterDiet(t: string): Intent['stricter_diet'] {
  if (/\bjain\b/.test(t)) return 'jain';
  if (/\b(pure veg|only veg|veg only|strictly veg|vegetarian|veg khana|shakahari|no meat|no chicken|no non[\s-]?veg)\b/.test(t) && !/\b(not|no longer|nahi|nahin) (a )?vegetarian\b/.test(t)) return 'veg';
  // A lone "veg" ("veg biryani", "something veg") only when nothing contradicts it:
  // "chicken biryani with a veg side" and "no veg, I want meat" are not veg orders.
  if (
    /(?<!non[\s-]?)\bveg\b/.test(t) &&
    !/\bnon[\s-]?veg\b/.test(t) &&
    !/\b(no|not|without|skip|nahi|nahin)\s+veg\b|\bveg\s+(nahi|nahin|mat)\b/.test(t) &&
    !MEAT_RE.test(t) &&
    !EGG_RE.test(t)
  ) {
    return 'veg';
  }
  if (/\beggetarian\b|\beggitarian\b/.test(t)) return 'eggetarian';
  return null;
}

function extractCuisine(t: string): Cuisine | null {
  for (const [re, c] of CUISINE_WORDS) if (re.test(t)) return c;
  return null;
}

function extractDish(t: string, cuisine: string | null): string | null {
  const hits: string[] = [];
  let rest = ` ${t} `;
  for (const w of DISH_WORDS) {
    const re = new RegExp(`\\b${w.replace(/\s+/g, '\\s+')}\\b`);
    if (re.test(rest)) {
      // "biryani" is a cuisine too; keep it as a dish only alongside other words ("chicken biryani").
      if (cuisine === 'Biryani' && w === 'biryani') continue;
      hits.push(w);
      rest = rest.replace(re, ' ');
    }
  }
  // Allergen-only mentions ("no egg") are not dishes.
  return hits.length ? hits.join(' ') : null;
}

function extractCourse(t: string): Intent['course'] {
  if (/\bbreakfast\b|\bnashta\b|\bnaashta\b/.test(t)) return 'breakfast';
  if (/\bdesserts?\b|\bsweet(s)?\b|\bmeetha\b|\bmithai\b/.test(t)) return 'dessert';
  if (/\bsnacks?\b|\bstarters?\b|\bappetizers?\b|\bchai time\b|\bevening snack\b/.test(t)) return 'snack';
  if (/\bdrinks?\b|\bbeverages?\b|\bjuice\b|\bshake\b|\blassi\b/.test(t)) return 'drink';
  // "khana" alone just means food ("kuch accha khana" is as vague as "something nice").
  if (/\blunch\b|\bdinner\b|\bmeal\b|\bmain course\b/.test(t)) return 'main';
  return null;
}

/** "Spice House 7", "from Biryani Hub 96": capitalised words, optionally ending in a number. Uses the original casing. */
export function extractRestaurantName(original: string): string | null {
  const fromMatch = /\b(?:from|at|order from|se)\s+((?:[A-Z][\w&']*\s+){0,4}(?:[A-Z][\w&']*|\d{1,3}))(?=\s|[.,!?]|$)/.exec(original);
  const numbered = /\b((?:[A-Z][\w&']*\s+){1,4}\d{1,3})\b/.exec(original);
  // "Paneer Tikka 2 plates" is a dish and a quantity, not a restaurant: a numbered
  // name made only of dish and cuisine words is skipped (a "from ..." name is kept).
  const numberedName = numbered?.[1]?.trim();
  const dishOnly = (name: string) => {
    const words = normaliseText(name.replace(/\d+$/, '')).split(' ').filter(Boolean);
    let rest = ` ${words.join(' ')} `;
    for (const w of DISH_WORDS) rest = rest.replace(new RegExp(`\\b${w.replace(/\s+/g, '\\s+')}\\b`, 'g'), ' ');
    for (const [re] of CUISINE_WORDS) rest = rest.replace(new RegExp(re.source, 'g'), ' ');
    return rest.trim() === '';
  };
  const pick = (fromMatch?.[1] ?? (numberedName && !dishOnly(numberedName) ? numberedName : undefined))?.trim();
  if (!pick) return null;
  // Skip a bare sentence start like "I" or a cuisine word alone.
  if (pick.split(/\s+/).length < 2 && !/\d/.test(pick)) return null;
  return pick;
}

function extractQuantity(t: string): number | null {
  const m =
    /\bmake it (\w+)\b/.exec(t) ??
    /\b(\w+) (?:plates?|portions?|servings?|of them|of those|pieces?|nos|packets?)\b/.exec(t) ??
    /\bx\s?(\d+)\b/.exec(t) ??
    /\b(\d+|one|two|three|four|five|six|ek|teen|char|paanch) (?:kar do|kardo|karo|kar dijiye)\b/.exec(t) ??
    /^(do) (?:kar do|kardo|karo|kar dijiye|wala|plate)\b/.exec(t) ??
    /\bquantity (?:to |of )?(\d+)\b/.exec(t) ??
    /\b(?:order|get|want|need|send)\s+(\d+|two|three|four|five|six)\b/.exec(t);
  if (!m) return null;
  const tok = m[1]!;
  if (tok === 'do') return 2;
  const n = numberToken(tok);
  return n !== null && n >= 0 && n <= 50 ? n : null;
}

/**
 * The user asks to cancel an order. Cancelling is irreversible, so this is
 * strict: the object must be the order ("cancel my order", "cancel it",
 * "order cancel kar do"); questions about cancelling ("can I cancel?",
 * "should I cancel it?"), negations ("I don't want to cancel") and removing
 * an item ("cancel the raita from my order") are not requests to cancel.
 * "Can you cancel my order?" is a polite request and counts.
 */
export function wantsCancel(t: string): boolean {
  if (!/\bcancel\b|\bnahi chahiye order\b/.test(t)) return false;
  // Negations anywhere before the word, and Hinglish "cancel mat karo".
  if (/\b(don't|dont|do not|does not|doesn't|not|never|no need to|won't|wont|didn't|didnt)\b[^.?!]{0,25}\bcancel/.test(t)) return false;
  if (/\bcancel\s+(mat|na|nahi|nahin)\b|\bmat\s+cancel\b/.test(t)) return false;
  // Questions about cancelling, as opposed to a polite request ("can you cancel").
  if (/\b(can|could|may|should|shall|do|must|would) (i|we)\b[^.?!]{0,20}\bcancel\b|\bhow (do|can|could|to)\b[^.?!]{0,20}\bcancel\b|\b(is it|am i|is there)\b[^.?!]{0,25}\bcancel|\bcancel\w*\s+(policy|fee|charges?)\b/.test(t)) return false;
  if (/\bnahi chahiye order\b/.test(t)) return true;
  // The object of "cancel" must be the order itself.
  return (
    /\bcancel\s+(?:(?:my|the|this|that|our|your)\s+)?(?:(?:last|latest|current|recent|whole|entire|food|placed)\s+)?(?:order|it|everything)\b(?!\s+(?:item|line|dish))/.test(t) ||
    /\border\b[^.?!]{0,15}\bcancel\s*(kar|karo|kardo|kar do|kijiye|karna|please|it)?\b(?![^.?!]*\bfrom\b)/.test(t) ||
    /^(?:please\s+)?cancel(?:\s+(?:kar do|kardo|karo|kijiye|please|now))*[.!]?$/.test(t) ||
    /\bcancel (kar do|kardo|karo|kijiye)\b/.test(t)
  ) && !/\bcancel\s+(?:the|my|this|that)\s+(?!order\b|it\b)[a-z]+[^.?!]*\bfrom\b/.test(t);
}

const EDIT_RE = {
  setQuantity: /\bmake it (\w+)\b|\b(\w+) kar do\b|\bchange (?:the )?quantity\b|\bquantity (?:to )?\d+\b|^do (kar do|kardo|karo)\b/,
  increase: /\b(one|1) more\b|\bek aur\b|\banother one\b|\badd (?:one|1) more\b|\bdouble it\b/,
  remove: /\b(remove|delete|drop|take out|hata do|hatao|hata de|nikal do|cancel the)\b/,
  swap: /\b(swap|replace|change it|change this|something else|instead|kuch aur|dusra|doosra|badal do|badlo|mat bhejo|nahi chahiye ye|ye wala nahi|different one|other option)\b/,
};

/**
 * "Show me the order again", "preview dikhao", "cart dikha do": the user wants
 * to see the order or cart, not to repeat a past order and not a new order.
 */
export function asksToSeeOrder(t: string): boolean {
  return (
    /\b(show|see|view|display|open|dikhao|dikha|dikhado|dikhana|batao|bata)\b[^.?!]{0,25}\b(order|preview|cart|bill|card|summary)\b/.test(t) ||
    /\b(order|preview|cart|bill|card)\b[^.?!]{0,15}\b(dikhao|dikha do|dikhana|dobara dikhao|phir se dikhao|batao)\b/.test(t)
  );
}

/** Repeat my usual / past order. "Usual" words always count; "order again" only when it is not "show me the order again". */
const USUAL_STRONG = /\b(my usual|the usual|usual order|wahi purana|jo hamesha|hamesha wala)\b/;
const USUAL_WEAK = /\b(same as (last time|before|usual)|repeat (my )?(last )?order|order again|pichla order|last order again)\b/;

/**
 * Deterministic intent parser for English and Hinglish. Never decides
 * safety: extra allergens and a stricter diet can only tighten later.
 *
 * Food and limits are read from the text WITHOUT the named restaurant's name
 * (`opts.restaurantName`, or the name found here), so "Dosa House 41" or
 * "Biryani Hub 96" never become the dish or cuisine (00-START-HERE finding 6).
 * Allergens, diet and loosen requests are read from the whole text, so a name
 * can only ever tighten them.
 */
export function parseIntentRules(text: string, opts: { cartLines?: number; restaurantName?: string | null } = {}): Intent {
  const original = latinise(text.trim());
  const t = normaliseText(original);
  const intent = emptyIntent();
  intent.language = detectLanguage(original);
  intent.restaurant_name = opts.restaurantName ?? extractRestaurantName(original);
  const food = normaliseText(withoutName(original, intent.restaurant_name));
  intent.max_total = extractMaxTotal(food);
  intent.max_eta = extractMaxEta(food);
  intent.spice = extractSpice(food);
  intent.extra_allergens = [...new Set([...extractAllergens(t), ...statedAllergens(original).map((w) => ALLERGEN_CANON[w] ?? w)])].sort();
  intent.loosen_request = detectLoosen(t);
  intent.stricter_diet = extractStricterDiet(t);
  intent.cuisine = extractCuisine(food);
  const allergenOnly = new Set(intent.extra_allergens);
  const dish = extractDish(food, intent.cuisine);
  intent.dish = dish && !dish.split(' ').every((w) => allergenOnly.has(w) || allergenOnly.has(ALLERGEN_CANON[w] ?? w)) ? dish : null;
  if (intent.dish && intent.extra_allergens.length) {
    // "no egg": egg is an exclusion, not the dish.
    const kept = intent.dish.split(' ').filter((w) => !allergenOnly.has(ALLERGEN_CANON[w] ?? w) && !allergenOnly.has(w));
    intent.dish = kept.length ? kept.join(' ') : null;
  }
  intent.course = extractCourse(food);
  intent.quantity = extractQuantity(food);
  intent.replace_cart = /\b(replace|empty|clear|new) (my |the )?cart\b|\bstart over\b|\bcart khali\b/.test(t);

  const hasCart = (opts.cartLines ?? 0) > 0;
  const seeOrder = asksToSeeOrder(t);
  if (/\b(track|where is|where's|status of|kahan hai|kab aayega|kab aaega|how long|eta of)\b.*\b(order|food|khana|delivery)?\b/.test(t) && /\b(order|food|khana|delivery|it|track)\b/.test(t)) {
    intent.kind = 'track';
  }
  if (wantsCancel(t)) intent.kind = 'cancel';
  if (USUAL_STRONG.test(t) || (USUAL_WEAK.test(t) && !seeOrder)) {
    intent.kind = 'usual';
  }
  // "Show me the order again": a question about the current order or cart, answered without ordering.
  if (intent.kind === 'chitchat' && seeOrder && !intent.dish && !intent.cuisine && !intent.course) intent.kind = 'question';
  // "Replace my cart with chicken biryani" is a new order, not a swap of one line.
  if (intent.kind === 'chitchat' && intent.replace_cart && (intent.dish || intent.cuisine)) intent.kind = 'order';
  if (intent.kind === 'chitchat') {
    let edit: Intent['edit_action'] = null;
    if (EDIT_RE.increase.test(t)) edit = 'increase';
    else if (EDIT_RE.setQuantity.test(t) && intent.quantity !== null) edit = 'set_quantity';
    else if (EDIT_RE.remove.test(t) && !intent.extra_allergens.length) edit = 'remove';
    else if (EDIT_RE.swap.test(t)) edit = 'swap';
    else if (hasCart && (intent.spice === 'less' || intent.spice === 'more') && !intent.dish && !intent.cuisine) edit = 'swap';
    if (edit) {
      intent.kind = 'edit';
      intent.edit_action = edit;
      if (edit === 'increase') intent.quantity = 1;
      const target = /\b(?:the|that|this|ye|yeh)\s+([a-z][a-z ]{2,30}?)(?:\s+(?:to|wala|wali|one|mat|instead)\b|$|[.,!?])/.exec(food);
      intent.edit_target = intent.dish ?? (target?.[1] && !/^(one|cart|order|it)$/.test(target[1].trim()) ? target[1].trim() : null);
    }
  }
  // "is it spicy?", "does it have peanuts?", "kya ye veg hai?": a question about
  // what is shown, not a new order, even though it names a food property.
  if (
    intent.kind === 'chitchat' &&
    /\?\s*$/.test(original) &&
    /^(is|are|does|do|did|was|will|would|has|have|kya|kitna|kitni|kitne|how|what|which|why|when)\b/.test(t) &&
    !/\b(get|order|send|bhej\w*|want|add|find|show|search|recommend|suggest|give|mangwa\w*|chahiye)\b/.test(t)
  ) {
    intent.kind = 'question';
  }
  if (intent.kind === 'chitchat') {
    const wantsFood =
      /\b(order|want|craving|hungry|bhook|get me|send|bhej|chahiye|suggest|recommend|feed me|something|anything|surprise me|kuch|khana|khaana|eat|food|dinner|lunch|breakfast|snack|dikhao|show me|find|search|looking for|any|you choose|your choice|you pick|you decide|aap hi bata|kuch bhi)\b/.test(t) ||
      intent.dish !== null ||
      intent.cuisine !== null ||
      intent.course !== null ||
      intent.spice !== null ||
      intent.max_total !== null ||
      intent.max_eta !== null;
    if (wantsFood) intent.kind = 'order';
    else if (/\?$|\b(what|which|how|why|can you|do you|is there|kya|kaun)\b/.test(t)) intent.kind = 'question';
  }
  return intent;
}

/** Diets from loosest to strictest. Chat may only move right. */
const DIET_ORDER = ['nonveg', 'eggetarian', 'veg', 'jain'] as const;
export function stricterOf<T extends (typeof DIET_ORDER)[number]>(a: T | null | undefined, b: T | null | undefined): T | null {
  if (!a) return b ?? null;
  if (!b) return a;
  return DIET_ORDER.indexOf(a) >= DIET_ORDER.indexOf(b) ? a : b;
}

const positive = (n: number | null | undefined, max: number) =>
  typeof n === 'number' && Number.isFinite(n) && n > 0 && n <= max ? Math.round(n) : null;

/** Map a free cuisine word from the model to a dataset cuisine, or null. */
export function canonicalCuisine(value: string | null | undefined): Cuisine | null {
  if (!value) return null;
  const v = value.trim().toLowerCase();
  const exact = CUISINES.find((c) => c.toLowerCase() === v);
  return exact ?? extractCuisine(v);
}

/**
 * Combine the model's reading with the rule reading. The model decides what
 * the user wants; numbers the rules found win (regexes do not hallucinate);
 * allergens are the union and the diet the stricter of both, so the model can
 * never drop an exclusion the rules saw. Values are sanitised.
 */
export function mergeIntents(rules: Intent, model: Intent | null): Intent {
  if (!model) return rules;
  // Rules win for usual and track (reads). Cancel is irreversible, so when a
  // model read the message it must agree: the rules alone cannot cancel.
  // A request the rules read as an order never becomes small talk: "something
  // nice" labelled chitchat by the model would skip the ask-or-act rule.
  const smallTalk = model.kind === 'chitchat' || model.kind === 'question';
  const kind = rules.kind === 'usual' || rules.kind === 'track' || (rules.kind === 'order' && smallTalk) ? rules.kind : model.kind;
  const clean = (s: string | null) => (s && s.trim() ? s.trim().slice(0, 80) : null);
  return {
    kind,
    dish: clean(model.dish) ?? rules.dish,
    cuisine: canonicalCuisine(model.cuisine) ?? rules.cuisine,
    course: model.course ?? rules.course,
    restaurant_name: rules.restaurant_name ?? clean(model.restaurant_name),
    max_total: rules.max_total ?? positive(model.max_total, 100_000),
    max_eta: rules.max_eta ?? positive(model.max_eta, 600),
    spice: rules.spice ?? model.spice,
    quantity: rules.quantity ?? positive(model.quantity, 50),
    edit_action: model.edit_action ?? rules.edit_action,
    edit_target: clean(model.edit_target) ?? rules.edit_target,
    extra_allergens: [...new Set([...rules.extra_allergens, ...model.extra_allergens.map((a) => a.trim().toLowerCase()).filter((a) => a && a.length <= 30)])].sort(),
    stricter_diet: stricterOf(rules.stricter_diet, model.stricter_diet),
    loosen_request: rules.loosen_request || model.loosen_request,
    replace_cart: rules.replace_cart || model.replace_cart,
    language: rules.language === 'hinglish' || model.language === 'hinglish' ? 'hinglish' : 'en',
  };
}

/** True when an order request names nothing to search by (LLD 8.3 row 3). Profile budget does not count. */
export function isVagueOrder(intent: Intent): boolean {
  return (
    intent.kind === 'order' &&
    !intent.dish &&
    !intent.cuisine &&
    !intent.course &&
    !intent.spice &&
    intent.max_total === null &&
    intent.max_eta === null &&
    !intent.restaurant_name
  );
}
