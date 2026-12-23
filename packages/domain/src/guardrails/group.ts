import { ALLERGENS, type Allergen, type Diet, type Profile } from '@twiggy/contracts';
import { normaliseAllergens } from './normalise';

// B4 group orders. While a group is open, the host's cart is checked against
// one merged profile: every member's allergens (canonical and custom) and the
// strictest diet. The merge is a safety rule, so it lives here with the rest;
// cart, catalogue and orders receive the merged profile through the profile
// service and run the unchanged assertDishAllowed on it.

/**
 * Allowed dishes shrink along this chain (LLD 7 diet table):
 * nonveg ⊃ eggetarian ⊃ veg ⊃ jain. So the strictest diet of a group is the
 * one furthest along it.
 */
const STRICTNESS: Readonly<Record<Diet, number>> = { nonveg: 0, eggetarian: 1, veg: 2, jain: 3 };

/** Strictest diet of the list. A value outside the enum fails closed to jain. */
export function strictestDiet(diets: readonly Diet[]): Diet {
  let best: Diet = 'nonveg';
  for (const d of diets) {
    const rank = STRICTNESS[d];
    if (rank === undefined) return 'jain';
    if (rank > STRICTNESS[best]) best = d;
  }
  return best;
}

const groupProfiles = new WeakSet<Profile>();

/** True for a profile built by mergeGroupProfile. Only changes wording, never a decision. */
export function isGroupProfile(profile: Profile): boolean {
  return groupProfiles.has(profile);
}

/**
 * The host's profile with every member's allergens added and the strictest
 * diet. Address, budget, user id and updated_at stay the host's. Filters only
 * tighten: nothing a member avoids is ever dropped.
 */
export function mergeGroupProfile(host: Profile, others: readonly Profile[]): Profile {
  const all = [host, ...others];
  const raw = all.flatMap((p) => [...p.allergens, ...p.custom_allergens]);
  // Run everything through the normaliser again, so a synonym in storage still blocks.
  const n = normaliseAllergens(raw);
  const canonical = new Set<Allergen>([...all.flatMap((p) => p.allergens), ...n.allergens]);
  const custom = new Set<string>([...all.flatMap((p) => p.custom_allergens), ...n.custom]);
  const merged: Profile = {
    user_id: host.user_id,
    diet: strictestDiet(all.map((p) => p.diet)),
    allergens: ALLERGENS.filter((a) => canonical.has(a)),
    custom_allergens: [...custom].sort(),
    budget: host.budget,
    address: { ...host.address },
    updated_at: host.updated_at,
  };
  groupProfiles.add(merged);
  return merged;
}
