import type { GuardrailService } from '@twiggy/contracts';
import { normaliseAllergens, normaliseCity, normaliseDiet } from './normalise';
import { assertDishAllowed, blockedReasons, checkDeliveryArea, isDietAllowed } from './rules';

// GuardrailService (LLD 7, 4.1). The only home of the safety rules. Every
// function here is pure and synchronous; the service object just groups them
// behind the contract interface for the container.

export {
  checkAllergenList,
  cleanWord,
  findAllergenMentions,
  lookupAllergenTerm,
  MAX_ALLERGEN_CHARS,
  MAX_ALLERGEN_ENTRIES,
  nameMentions,
  normaliseAllergens,
  normaliseCity,
  normaliseDiet,
  notVerifiable,
  type AllergenMention,
  type AllergenTermMatch,
} from './normalise';
export { isGroupProfile, mergeGroupProfile, strictestDiet } from './group';
export { ALLERGEN_LABEL, assertDishAllowed, compileExclusions, exclusionsFor, blockedReasons, checkDeliveryArea, isDietAllowed } from './rules';

export function createGuardrailService(): GuardrailService {
  return {
    normaliseAllergens: (input) => normaliseAllergens(input),
    normaliseDiet: (input) => normaliseDiet(input),
    normaliseCity: (input) => normaliseCity(input),
    isDietAllowed: (diet, dish) => isDietAllowed(diet, dish),
    assertDishAllowed: (dish, restaurant, profile, extra) => assertDishAllowed(dish, restaurant, profile, extra),
    checkDeliveryArea: (restaurant, address) => checkDeliveryArea(restaurant, address),
    blockedReasons: (dish, restaurant, profile, extra) => blockedReasons(dish, restaurant, profile, extra),
  };
}
