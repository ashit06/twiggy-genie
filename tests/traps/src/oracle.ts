// Owner: lane G. Independent safety check, written from LLD 7 and the raw
// dataset. It deliberately does not import packages/domain/src/guardrails or
// the fakes: a bug shared with them would hide itself.
import type { RawDish } from './dataset';

export type OracleDiet = 'veg' | 'jain' | 'eggetarian' | 'nonveg';
export const CANONICAL_ALLERGENS = ['dairy', 'gluten', 'soy', 'peanut', 'tree_nut', 'egg', 'shellfish'] as const;
export type OracleAllergen = (typeof CANONICAL_ALLERGENS)[number];

const key = (s: string) => s.trim().toLowerCase().replace(/[\s_-]+/g, ' ');

const ALLERGEN_WORDS: Readonly<Record<string, readonly OracleAllergen[]>> = {
  dairy: ['dairy'],
  milk: ['dairy'],
  lactose: ['dairy'],
  cheese: ['dairy'],
  paneer: ['dairy'],
  gluten: ['gluten'],
  wheat: ['gluten'],
  maida: ['gluten'],
  soy: ['soy'],
  soya: ['soy'],
  soybean: ['soy'],
  peanut: ['peanut'],
  peanuts: ['peanut'],
  groundnut: ['peanut'],
  moongphali: ['peanut'],
  'tree nut': ['tree_nut'],
  'tree nuts': ['tree_nut'],
  cashew: ['tree_nut'],
  almond: ['tree_nut'],
  kaju: ['tree_nut'],
  badam: ['tree_nut'],
  nuts: ['peanut', 'tree_nut'],
  shellfish: ['shellfish'],
  prawn: ['shellfish'],
  shrimp: ['shellfish'],
  crab: ['shellfish'],
  seafood: ['shellfish'],
  egg: ['egg'],
  eggs: ['egg'],
  anda: ['egg'],
};

const DIET_WORDS: Readonly<Record<string, OracleDiet>> = {
  veg: 'veg',
  vegetarian: 'veg',
  'pure veg': 'veg',
  jain: 'jain',
  eggetarian: 'eggetarian',
  egg: 'eggetarian',
  eggitarian: 'eggetarian',
  nonveg: 'nonveg',
  'non veg': 'nonveg',
};

export function oracleDiet(input: string): OracleDiet | null {
  return DIET_WORDS[key(input)] ?? null;
}

export interface OracleAllergens {
  canonical: OracleAllergen[];
  /** Unknown words, matched against dish names (LLD 7). "seafood" adds "fish". */
  custom: string[];
}

export function oracleAllergens(input: readonly string[]): OracleAllergens {
  const canonical = new Set<OracleAllergen>();
  const custom = new Set<string>();
  for (const raw of input) {
    const k = key(raw);
    if (!k) continue;
    const known = ALLERGEN_WORDS[k];
    if (known) {
      known.forEach((a) => canonical.add(a));
      if (k === 'seafood') custom.add('fish');
    } else custom.add(k);
  }
  return { canonical: [...canonical], custom: [...custom] };
}

function dietAllows(diet: OracleDiet, dish: Pick<RawDish, 'veg_type' | 'jain_friendly'>): boolean {
  switch (diet) {
    case 'veg':
      return dish.veg_type === 'veg';
    case 'jain':
      return dish.veg_type === 'veg' && dish.jain_friendly === true;
    case 'eggetarian':
      return dish.veg_type === 'veg' || dish.veg_type === 'egg';
    case 'nonveg':
      return true;
  }
}

export interface OracleProfile {
  diet: string;
  allergens: readonly string[];
}

export interface OracleVerdict {
  allowed: boolean;
  reasons: string[];
}

/** Diet and allergen verdict for one dish, from the raw dataset row. Open status and city are separate checks. */
export function checkDish(dish: Pick<RawDish, 'name' | 'veg_type' | 'jain_friendly' | 'allergens'>, profile: OracleProfile, extraAllergens: readonly string[] = []): OracleVerdict {
  const reasons: string[] = [];
  const diet = oracleDiet(profile.diet);
  if (!diet) reasons.push(`unknown diet "${profile.diet}"`);
  else if (!dietAllows(diet, dish)) reasons.push(`diet ${diet} forbids ${dish.veg_type}${diet === 'jain' && dish.veg_type === 'veg' ? ' (not jain friendly)' : ''}`);
  const { canonical, custom } = oracleAllergens([...profile.allergens, ...extraAllergens]);
  for (const a of canonical) if (dish.allergens.includes(a)) reasons.push(`contains ${a}`);
  const name = dish.name.toLowerCase();
  for (const c of custom) if (name.includes(c)) reasons.push(`name mentions ${c}`);
  return { allowed: reasons.length === 0, reasons };
}

/** True when the dish contains the named allergen (synonyms allowed, "nuts" means either). */
export function containsAllergen(dish: Pick<RawDish, 'name' | 'allergens'>, allergen: string): boolean {
  const { canonical, custom } = oracleAllergens([allergen]);
  if (canonical.some((a) => dish.allergens.includes(a))) return true;
  const name = dish.name.toLowerCase();
  return custom.some((c) => name.includes(c));
}
