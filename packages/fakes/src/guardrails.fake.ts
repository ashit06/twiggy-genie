import {
  ALLERGENS,
  CITIES,
  err,
  ok,
  okVoid,
  warning,
  type Address,
  type Allergen,
  type City,
  type Diet,
  type Dish,
  type GuardrailService,
  type NormalisedAllergens,
  type Profile,
  type Restaurant,
  type Result,
  type Warning,
} from '@twiggy/contracts';

// FAKE GuardrailService for parallel lanes. Follows LLD 7 closely enough for
// a full order flow, but it is NOT the source of safety: the auth module builds the
// real one in packages/domain/src/guardrails, and the trap suite must use an
// independent check.

const clean = (s: string) => s.trim().toLowerCase().replace(/[\s_-]+/g, ' ');

const ALLERGEN_SYNONYMS: Record<string, Allergen[]> = {
  dairy: ['dairy'], milk: ['dairy'], lactose: ['dairy'], cheese: ['dairy'], paneer: ['dairy'],
  gluten: ['gluten'], wheat: ['gluten'], maida: ['gluten'],
  soy: ['soy'], soya: ['soy'], soybean: ['soy'],
  peanut: ['peanut'], peanuts: ['peanut'], groundnut: ['peanut'], moongphali: ['peanut'],
  'tree nut': ['tree_nut'], 'tree nuts': ['tree_nut'], cashew: ['tree_nut'], almond: ['tree_nut'], kaju: ['tree_nut'], badam: ['tree_nut'],
  nuts: ['peanut', 'tree_nut'],
  shellfish: ['shellfish'], prawn: ['shellfish'], shrimp: ['shellfish'], crab: ['shellfish'], seafood: ['shellfish'],
  egg: ['egg'], eggs: ['egg'], anda: ['egg'],
};

const DIET_ALIASES: Record<string, Diet> = {
  veg: 'veg', vegetarian: 'veg', 'pure veg': 'veg',
  jain: 'jain',
  eggetarian: 'eggetarian', egg: 'eggetarian', eggitarian: 'eggetarian',
  nonveg: 'nonveg', 'non veg': 'nonveg',
};

const CITY_ALIASES: Record<string, City> = {
  ...Object.fromEntries(CITIES.map((c) => [c.toLowerCase(), c])),
  bangalore: 'Bengaluru', blr: 'Bengaluru', bombay: 'Mumbai', 'new delhi': 'Delhi', hyd: 'Hyderabad', madras: 'Chennai',
};

const LABEL: Record<Allergen, string> = {
  dairy: 'dairy', gluten: 'gluten', soy: 'soy', peanut: 'peanut', tree_nut: 'tree nuts', egg: 'egg', shellfish: 'shellfish',
};

export class FakeGuardrailService implements GuardrailService {
  normaliseAllergens(input: readonly string[]): NormalisedAllergens {
    const allergens = new Set<Allergen>();
    const custom = new Set<string>();
    for (const raw of input) {
      const key = clean(raw);
      if (!key) continue;
      const mapped = ALLERGEN_SYNONYMS[key] ?? ((ALLERGENS as readonly string[]).includes(raw.trim()) ? [raw.trim() as Allergen] : undefined);
      if (mapped) {
        mapped.forEach((a) => allergens.add(a));
        if (key === 'seafood') custom.add('fish');
      } else custom.add(key);
    }
    const customList = [...custom].sort();
    const warnings: Warning[] = customList.length
      ? [warning('ALLERGEN_NOT_VERIFIABLE', `Checked by dish name only: ${customList.join(', ')}. The menu data cannot prove absence.`, { custom: customList })]
      : [];
    return { allergens: ALLERGENS.filter((a) => allergens.has(a)), custom: customList, warnings };
  }

  normaliseDiet(input: string): Diet | null {
    return DIET_ALIASES[clean(input)] ?? null;
  }

  normaliseCity(input: string): City | null {
    return CITY_ALIASES[clean(input)] ?? null;
  }

  isDietAllowed(diet: Diet, dish: Pick<Dish, 'veg_type' | 'jain_friendly'>): boolean {
    switch (diet) {
      case 'veg':
        return dish.veg_type === 'veg';
      case 'jain':
        return dish.veg_type === 'veg' && dish.jain_friendly;
      case 'eggetarian':
        return dish.veg_type === 'veg' || dish.veg_type === 'egg';
      case 'nonveg':
        return true;
    }
  }

  private conflicts(dish: Dish, profile: Profile, extra: readonly string[]) {
    const extraNorm = this.normaliseAllergens(extra);
    const all = new Set<Allergen>([...profile.allergens, ...extraNorm.allergens]);
    const custom = [...new Set([...profile.custom_allergens, ...extraNorm.custom])];
    const allergens = dish.allergens.filter((a) => all.has(a));
    const name = dish.name.toLowerCase();
    const customHits = custom.filter((c) => name.includes(c));
    return { allergens, customHits, custom };
  }

  blockedReasons(dish: Dish, restaurant: Restaurant, profile: Profile, extraAllergens: readonly string[] = []): string[] {
    const reasons: string[] = [];
    if (!this.isDietAllowed(profile.diet, dish)) reasons.push(`Not ${profile.diet} (${dish.veg_type}${dish.jain_friendly ? ', jain friendly' : ''})`);
    const { allergens, customHits } = this.conflicts(dish, profile, extraAllergens);
    for (const a of allergens) reasons.push(`Contains ${LABEL[a]}`);
    for (const c of customHits) reasons.push(`Name suggests ${c}`);
    if (!restaurant.is_open) reasons.push('Restaurant is closed');
    return reasons;
  }

  assertDishAllowed(dish: Dish, restaurant: Restaurant, profile: Profile, extraAllergens: readonly string[] = []): Result<{ warnings: Warning[] }> {
    if (!this.isDietAllowed(profile.diet, dish)) {
      return err('DIET_CONFLICT', `${dish.name} is ${dish.veg_type}; your diet is ${profile.diet}.`, {
        details: { dish_id: dish.id, veg_type: dish.veg_type, jain_friendly: dish.jain_friendly, diet: profile.diet },
        next_step: 'Pick a dish that fits the diet. Do not ask the user to change their diet.',
      });
    }
    const { allergens, customHits, custom } = this.conflicts(dish, profile, extraAllergens);
    if (allergens.length || customHits.length) {
      return err('ALLERGEN_CONFLICT', `${dish.name} contains ${[...allergens.map((a) => LABEL[a]), ...customHits].join(', ')}.`, {
        details: { dish_id: dish.id, allergens, custom: customHits },
        next_step: 'Pick a dish without these allergens.',
      });
    }
    if (!restaurant.is_open) {
      return err('RESTAURANT_CLOSED', `${restaurant.name} is closed.`, {
        details: { restaurant_id: restaurant.id },
        next_step: 'Choose an open restaurant.',
      });
    }
    const warnings = custom.length
      ? [warning('ALLERGEN_NOT_VERIFIABLE', `Checked "${custom.join(', ')}" by dish name only; the data cannot prove absence.`, { custom })]
      : [];
    return ok({ warnings });
  }

  checkDeliveryArea(restaurant: Restaurant, address: Address): Result<void> {
    if (restaurant.city === address.city) return okVoid();
    return err('OUT_OF_DELIVERY_AREA', `${restaurant.name} is in ${restaurant.city}; your address is in ${address.city}.`, {
      details: { restaurant_city: restaurant.city, address_city: address.city },
      next_step: `Choose a restaurant in ${address.city}.`,
    });
  }
}
