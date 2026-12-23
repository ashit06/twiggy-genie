import { eq } from 'drizzle-orm';
import {
  CITIES,
  CITY_CENTRE,
  err,
  ok,
  type Clock,
  type Profile,
  type ProfileService,
  type ProfileUpdate,
  type Result,
} from '@twiggy/contracts';
import { profiles, type Database } from '@twiggy/db';
import { checkAllergenList, normaliseAllergens, normaliseCity, normaliseDiet } from '../guardrails';
import { haversineKm } from '../catalog/geo';
import { addressControlError, budgetError, cityCentreText, hasControlChars, isValidBudget, loadProfile, MAX_ADDRESS_LENGTH } from './repo';

// ProfileService on Postgres (LLD 2, 4). The user id always comes from an
// authenticated token; every query filters by it.

/** How far a profile address may be from its city centre. Restaurants sit 1.3 to 12.1 km from it. */
export const MAX_ADDRESS_KM_FROM_CENTRE = 40;

const unknownUser = () => err('UNAUTHORIZED', 'Unknown user.');

export function createProfileService(deps: { db: Database; clock: Clock }): ProfileService {
  const { db, clock } = deps;

  async function get(userId: string): Promise<Result<Profile>> {
    const profile = await loadProfile(db, userId);
    return profile ? ok(profile) : unknownUser();
  }

  async function update(userId: string, input: ProfileUpdate): Promise<Result<Profile>> {
    // Validate everything before touching the row.
    const diet = input.diet !== undefined ? normaliseDiet(input.diet) : undefined;
    if (diet === null) {
      return err('UNKNOWN_DIET', `Unknown diet "${String(input.diet).slice(0, 40)}". Use veg, jain, eggetarian or nonveg.`, {
        details: { field: 'diet' },
      });
    }
    const city = input.city !== undefined ? normaliseCity(input.city) : undefined;
    if (city === null) {
      return err('UNKNOWN_CITY', `Unknown city "${String(input.city).slice(0, 40)}". We deliver in ${CITIES.join(', ')}.`, {
        details: { field: 'city' },
      });
    }
    if (input.budget !== undefined && input.budget !== null && !isValidBudget(input.budget)) return budgetError();
    if (input.allergens !== undefined && !Array.isArray(input.allergens)) {
      return err('VALIDATION_ERROR', 'allergens must be a list of strings.', { details: { field: 'allergens' } });
    }
    const allergenList = input.allergens !== undefined ? checkAllergenList(input.allergens, 'allergens') : null;
    if (allergenList && !allergenList.ok) return allergenList;
    const addressText = input.address_text?.trim();
    if (addressText !== undefined && addressText.length > MAX_ADDRESS_LENGTH) {
      return err('VALIDATION_ERROR', `address_text is longer than ${MAX_ADDRESS_LENGTH} characters.`, { details: { field: 'address_text' } });
    }
    if (addressText !== undefined && hasControlChars(addressText)) return addressControlError();
    for (const [field, value, limit] of [['lat', input.lat, 90], ['lng', input.lng, 180]] as const) {
      if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > limit)) {
        return err('VALIDATION_ERROR', `${field} must be a number between -${limit} and ${limit}.`, { details: { field } });
      }
    }

    return db.transaction(async (tx) => {
      const current = await loadProfile(tx, userId, { forUpdate: true });
      if (!current) return unknownUser();
      const next: Profile = structuredClone(current);
      if (diet) next.diet = diet;
      if (input.allergens !== undefined) {
        const n = normaliseAllergens(allergenList?.ok ? allergenList.value : []);
        next.allergens = n.allergens;
        next.custom_allergens = n.custom;
      }
      if (input.budget !== undefined) next.budget = input.budget;
      if (city && city !== current.address.city) {
        // A new city moves the address to its centre unless the caller says otherwise.
        const [lat, lng] = CITY_CENTRE[city];
        next.address = { text: cityCentreText(city), city, lat, lng };
      }
      if (addressText !== undefined) next.address.text = addressText || cityCentreText(next.address.city);
      if (input.lat !== undefined) next.address.lat = input.lat;
      if (input.lng !== undefined) next.address.lng = input.lng;
      // Attack finding 9: the point must lie in the profile's city. Only
      // checked when the caller sends coordinates; a city centre always passes.
      if (input.lat !== undefined || input.lng !== undefined) {
        const [clat, clng] = CITY_CENTRE[next.address.city];
        const km = haversineKm({ lat: clat, lng: clng }, next.address);
        if (km > MAX_ADDRESS_KM_FROM_CENTRE) {
          return err(
            'VALIDATION_ERROR',
            `The coordinates are ${Math.round(km)} km from ${next.address.city} city centre; a delivery address must be within ${MAX_ADDRESS_KM_FROM_CENTRE} km of the profile's city.`,
            {
              details: { field: 'lat', city: next.address.city, km_from_centre: Math.round(km), max_km: MAX_ADDRESS_KM_FROM_CENTRE },
              next_step: 'Send coordinates in the profile city, or change city as well.',
            },
          );
        }
      }
      const updatedAt = clock.now();
      next.updated_at = updatedAt.toISOString();
      await tx
        .update(profiles)
        .set({
          diet: next.diet,
          allergens: next.allergens,
          customAllergens: next.custom_allergens,
          budget: next.budget,
          addressText: next.address.text,
          city: next.address.city,
          lat: next.address.lat,
          lng: next.address.lng,
          updatedAt,
        })
        .where(eq(profiles.userId, userId));
      return ok(next);
    });
  }

  async function summary(userId: string) {
    const p = await get(userId);
    if (!p.ok) return p;
    const { diet, allergens, custom_allergens, budget, address } = p.value;
    return ok({ diet, allergens, custom_allergens, budget, city: address.city });
  }

  return { get, update, summary };
}
