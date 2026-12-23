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
import { addressControlError, budgetError, cityCentreText, hasControlChars, isValidBudget, loadProfile, MAX_ADDRESS_LENGTH } from './repo';

// ProfileService on Postgres (LLD 2, 4). The user id always comes from an
// authenticated token; every query filters by it.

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
