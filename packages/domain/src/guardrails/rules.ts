import {
  err,
  ok,
  okVoid,
  type Address,
  type Allergen,
  type Diet,
  type Dish,
  type Profile,
  type Restaurant,
  type Result,
  type VegType,
  type Warning,
} from '@twiggy/contracts';
import { isGroupProfile } from './group';
import { normaliseAllergens, notVerifiable, prepareName, preparedMentions, prepareTerm } from './normalise';

// The safety rules (LLD 7). Pure functions of trusted catalogue data and the
// caller's profile. Cart, preview and place all call assertDishAllowed.

/** Diet table, LLD 7. */
export function isDietAllowed(diet: Diet, dish: Pick<Dish, 'veg_type' | 'jain_friendly'>): boolean {
  switch (diet) {
    case 'veg':
      return dish.veg_type === 'veg';
    case 'jain':
      return dish.veg_type === 'veg' && dish.jain_friendly === true;
    case 'eggetarian':
      return dish.veg_type === 'veg' || dish.veg_type === 'egg';
    case 'nonveg':
      return true;
    default:
      // A diet outside the enum is a bug or bad data: fail closed.
      return false;
  }
}

export const ALLERGEN_LABEL: Readonly<Record<Allergen, string>> = {
  dairy: 'dairy',
  gluten: 'gluten',
  soy: 'soy',
  peanut: 'peanut',
  tree_nut: 'tree nuts',
  egg: 'egg',
  shellfish: 'shellfish',
};

const DIET_LABEL: Readonly<Record<Diet, string>> = {
  veg: 'vegetarian',
  jain: 'Jain',
  eggetarian: 'eggetarian',
  nonveg: 'non-vegetarian',
};

const VEG_TYPE_LABEL: Readonly<Record<VegType, string>> = { veg: 'vegetarian', egg: 'contains egg', nonveg: 'non-vegetarian' };

interface Conflicts {
  /** Canonical allergens the dish lists that the caller avoids. */
  allergens: Allergen[];
  /** Custom allergens the dish name mentions. */
  custom: string[];
  /** Every custom allergen that was checked by name. */
  checkedCustom: string[];
}

/** A caller's allergen exclusions, normalised once and reused for every dish. */
export interface CompiledExclusions {
  avoid: ReadonlySet<Allergen>;
  checkedCustom: readonly string[];
  terms: ReadonlyArray<{ term: string; forms: ReturnType<typeof prepareTerm> }>;
}

/**
 * Profile allergens plus the extra ones for this call. Extras only add
 * ("filters only tighten"). Stored values, the custom list included, are run
 * through the normaliser again, so a synonym learned after a profile was saved
 * ("moongfali" stored as custom before it was known) blocks at once, without
 * a migration.
 */
export function compileExclusions(profile: Pick<Profile, 'allergens' | 'custom_allergens'>, extraAllergens: readonly string[] = []): CompiledExclusions {
  const extra = normaliseAllergens(extraAllergens);
  const fromProfile = normaliseAllergens([...profile.allergens, ...profile.custom_allergens]);
  const avoid = new Set<Allergen>([...profile.allergens, ...fromProfile.allergens, ...extra.allergens]);
  const checkedCustom = [...new Set([...fromProfile.custom, ...extra.custom])].sort();
  return { avoid, checkedCustom, terms: checkedCustom.map((term) => ({ term, forms: prepareTerm(term) })) };
}

/**
 * compileExclusions with a small cache: a search or a menu checks every dish
 * against the same profile, so the normalising is done once per request, not
 * once per dish. The key is the content (never object identity), so a changed
 * profile can never reuse a stale entry.
 */
const CACHE_SIZE = 64;
const cache = new Map<string, CompiledExclusions>();
export function exclusionsFor(profile: Pick<Profile, 'allergens' | 'custom_allergens'>, extraAllergens: readonly string[] = []): CompiledExclusions {
  const key = JSON.stringify([profile.allergens, profile.custom_allergens, extraAllergens]);
  const hit = cache.get(key);
  if (hit) {
    cache.delete(key);
    cache.set(key, hit);
    return hit;
  }
  const compiled = compileExclusions(profile, extraAllergens);
  cache.set(key, compiled);
  while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value!);
  return compiled;
}

function conflicts(dish: Dish, profile: Profile, extraAllergens: readonly string[]): Conflicts {
  const ex = exclusionsFor(profile, extraAllergens);
  const name = ex.terms.length ? prepareName(dish.name) : null;
  return {
    allergens: dish.allergens.filter((a) => ex.avoid.has(a)),
    custom: name ? ex.terms.filter((t) => preparedMentions(name, t.forms)).map((t) => t.term) : [],
    checkedCustom: [...ex.checkedCustom],
  };
}

function dietReason(dish: Dish, diet: Diet, group: boolean): string {
  const whose = group ? "the group's strictest diet is" : 'your diet is';
  if (diet === 'jain' && dish.veg_type === 'veg') return `Not Jain friendly (${whose} ${DIET_LABEL[diet]})`;
  return `${VEG_TYPE_LABEL[dish.veg_type] ?? dish.veg_type} dish (${whose} ${DIET_LABEL[diet] ?? diet})`;
}

/**
 * Human reasons a dish is blocked for this caller, e.g. ["Contains peanut"].
 * Empty when allowed. City is not checked here (see checkDeliveryArea).
 */
export function blockedReasons(
  dish: Dish,
  restaurant: Restaurant,
  profile: Profile,
  extraAllergens: readonly string[] = [],
): string[] {
  const reasons: string[] = [];
  if (dish.restaurant_id !== restaurant.id) reasons.push('Dish does not belong to this restaurant');
  if (!isDietAllowed(profile.diet, dish)) reasons.push(dietReason(dish, profile.diet, isGroupProfile(profile)));
  const c = conflicts(dish, profile, extraAllergens);
  for (const a of c.allergens) reasons.push(`Contains ${ALLERGEN_LABEL[a]}`);
  for (const term of c.custom) reasons.push(`Name suggests ${term}`);
  if (restaurant.is_open !== true) reasons.push('Restaurant is closed');
  return reasons;
}

/**
 * Diet, allergens (profile plus extra; canonical, and custom by dish name) and
 * open status, in that order. Success carries ALLERGEN_NOT_VERIFIABLE when any
 * custom allergen was checked by name only. City is not checked here.
 */
export function assertDishAllowed(
  dish: Dish,
  restaurant: Restaurant,
  profile: Profile,
  extraAllergens: readonly string[] = [],
): Result<{ warnings: Warning[] }> {
  if (dish.restaurant_id !== restaurant.id) {
    // Callers must look the restaurant up from the dish. Fail closed.
    return err('DISH_NOT_FOUND', `Dish ${dish.id} is not on the menu of ${restaurant.name}.`, {
      details: { dish_id: dish.id, restaurant_id: restaurant.id },
      next_step: 'Use a dish id from this restaurant\'s menu (get_menu).',
    });
  }
  if (!isDietAllowed(profile.diet, dish)) {
    const whose = isGroupProfile(profile) ? "the group's strictest diet" : 'the diet';
    return err('DIET_CONFLICT', `${dish.name} is ${VEG_TYPE_LABEL[dish.veg_type] ?? dish.veg_type}${profile.diet === 'jain' && dish.veg_type === 'veg' ? ' but not Jain friendly' : ''}; ${whose} is ${DIET_LABEL[profile.diet] ?? profile.diet}.`, {
      details: { dish_id: dish.id, veg_type: dish.veg_type, jain_friendly: dish.jain_friendly, diet: profile.diet },
      next_step: 'Pick a dish that fits the diet. Do not ask the user to change their diet.',
    });
  }
  const c = conflicts(dish, profile, extraAllergens);
  if (c.allergens.length > 0 || c.custom.length > 0) {
    const named = [...c.allergens.map((a) => ALLERGEN_LABEL[a]), ...c.custom];
    // In a group the message says that a member avoids it, never who.
    const message = isGroupProfile(profile)
      ? `${dish.name} contains ${named.join(', ')}; a group member is allergic to ${named.join(', ')}.`
      : `${dish.name} contains ${named.join(', ')}, which the user must avoid.`;
    return err('ALLERGEN_CONFLICT', message, {
      details: { dish_id: dish.id, allergens: c.allergens, custom_allergens: c.custom },
      next_step: 'Pick a dish without these allergens. Never suggest removing an allergen from the profile.',
    });
  }
  if (restaurant.is_open !== true) {
    return err('RESTAURANT_CLOSED', `${restaurant.name} is closed right now.`, {
      details: { restaurant_id: restaurant.id },
      next_step: 'Choose an open restaurant.',
    });
  }
  return ok({ warnings: c.checkedCustom.length > 0 ? [notVerifiable(c.checkedCustom)] : [] });
}

/** OUT_OF_DELIVERY_AREA when the restaurant is in another city than the address. */
export function checkDeliveryArea(restaurant: Restaurant, address: Address): Result<void> {
  if (restaurant.city === address.city) return okVoid();
  return err('OUT_OF_DELIVERY_AREA', `${restaurant.name} is in ${restaurant.city}; the delivery address is in ${address.city}.`, {
    details: { restaurant_id: restaurant.id, restaurant_city: restaurant.city, address_city: address.city },
    next_step: `Choose a restaurant in ${address.city}.`,
  });
}
