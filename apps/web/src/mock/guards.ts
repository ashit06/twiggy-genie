import { ALLERGENS, CITIES, type Allergen, type City, type Diet, type Dish, type Profile } from '@twiggy/contracts';

// MOCK ONLY. A stand-in so the mock server behaves plausibly. It is not a
// safety rule: the real guardrails live in packages/domain/src/guardrails and
// the UI never decides what is safe.

const clean = (s: string) => s.trim().toLowerCase().replace(/[\s_-]+/g, ' ');

const SYNONYMS: Record<string, Allergen[]> = {
  milk: ['dairy'], lactose: ['dairy'], cheese: ['dairy'], paneer: ['dairy'], wheat: ['gluten'], maida: ['gluten'],
  soya: ['soy'], soybean: ['soy'], peanuts: ['peanut'], groundnut: ['peanut'], cashew: ['tree_nut'], almond: ['tree_nut'],
  'tree nut': ['tree_nut'], 'tree nuts': ['tree_nut'], nuts: ['peanut', 'tree_nut'], prawn: ['shellfish'], shrimp: ['shellfish'],
  seafood: ['shellfish'], eggs: ['egg'],
};

export function normaliseAllergens(input: readonly string[]): { allergens: Allergen[]; custom: string[] } {
  const set = new Set<Allergen>();
  const custom = new Set<string>();
  for (const raw of input) {
    const key = clean(raw);
    if (!key) continue;
    const canonical = (ALLERGENS as readonly string[]).includes(key.replace(' ', '_')) ? [key.replace(' ', '_') as Allergen] : null;
    const mapped = canonical ?? SYNONYMS[key];
    if (mapped) mapped.forEach((a) => set.add(a));
    else custom.add(key);
    if (key === 'seafood') custom.add('fish');
  }
  return { allergens: ALLERGENS.filter((a) => set.has(a)), custom: [...custom].sort() };
}

const DIETS: Record<string, Diet> = {
  veg: 'veg', vegetarian: 'veg', 'pure veg': 'veg', jain: 'jain', eggetarian: 'eggetarian', egg: 'eggetarian',
  eggitarian: 'eggetarian', nonveg: 'nonveg', 'non veg': 'nonveg',
};
export const normaliseDiet = (s: string): Diet | null => DIETS[clean(s)] ?? null;

const CITY_ALIASES: Record<string, City> = {
  ...Object.fromEntries(CITIES.map((c) => [c.toLowerCase(), c])),
  bangalore: 'Bengaluru', blr: 'Bengaluru', bombay: 'Mumbai', 'new delhi': 'Delhi', hyd: 'Hyderabad', madras: 'Chennai',
};
export const normaliseCity = (s: string): City | null => CITY_ALIASES[clean(s)] ?? null;

export function blockedReasons(dish: Dish, profile: Profile): string[] {
  const reasons: string[] = [];
  const diet = profile.diet;
  const dietOk =
    diet === 'nonveg' ||
    (diet === 'veg' && dish.veg_type === 'veg') ||
    (diet === 'jain' && dish.veg_type === 'veg' && dish.jain_friendly) ||
    (diet === 'eggetarian' && dish.veg_type !== 'nonveg');
  if (!dietOk) reasons.push(diet === 'jain' && dish.veg_type === 'veg' ? 'Not Jain-friendly' : `Not ${diet === 'eggetarian' ? 'eggetarian' : diet}`);
  for (const a of dish.allergens) if (profile.allergens.includes(a)) reasons.push(`Contains ${a.replace('_', ' ')}`);
  for (const c of profile.custom_allergens) if (dish.name.toLowerCase().includes(c)) reasons.push(`Contains ${c}`);
  return reasons;
}
