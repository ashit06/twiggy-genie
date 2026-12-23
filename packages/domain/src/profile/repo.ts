import { eq } from 'drizzle-orm';
import {
  ALLERGENS,
  BudgetSchema,
  CITIES,
  CITY_CENTRE,
  DEFAULT_CITY,
  DIETS,
  err,
  ok,
  type Allergen,
  type City,
  type Diet,
  type Profile,
  type Result,
  type Warning,
} from '@twiggy/contracts';
import { profiles, type DbExecutor } from '@twiggy/db';
import { normaliseAllergens, normaliseCity, normaliseDiet } from '../guardrails';

// Profile rows and the shared input normaliser used by sign-up, eval tokens
// and profile updates (LLD 2, 4, 4.1). Every query filters by user id.

export type ProfileRow = typeof profiles.$inferSelect;

export const MAX_ADDRESS_LENGTH = 300;

/**
 * Highest budget accepted, in rupees. The contract only says "above 0"; the
 * column is a Postgres int4, so anything larger must be refused here as a
 * VALIDATION_ERROR instead of failing inside the insert.
 */
export const MAX_BUDGET = 10_000_000;

/** A whole number of rupees in 1..MAX_BUDGET. */
export function isValidBudget(value: unknown): value is number {
  return BudgetSchema.safeParse(value).success && (value as number) <= MAX_BUDGET;
}

/**
 * Postgres text cannot hold NUL, and no real email, label or address has
 * control characters. Free text is checked with this before it reaches a query.
 */
export function hasControlChars(value: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(value);
}

export function cityCentreText(city: City): string {
  return `${city} city centre`;
}

const isDiet = (v: string): v is Diet => (DIETS as readonly string[]).includes(v);
const isCity = (v: string): v is City => (CITIES as readonly string[]).includes(v);
const isAllergen = (v: string): v is Allergen => (ALLERGENS as readonly string[]).includes(v);

/** Row to the contract shape. A row the CHECKs should have stopped fails closed (throws). */
export function profileFromRow(row: ProfileRow): Profile {
  if (!isDiet(row.diet)) throw new Error(`profile ${row.userId}: invalid diet in storage`);
  if (!isCity(row.city)) throw new Error(`profile ${row.userId}: invalid city in storage`);
  return {
    user_id: row.userId,
    diet: row.diet,
    allergens: ALLERGENS.filter((a) => row.allergens.includes(a)),
    // Anything non-canonical in `allergens` is still honoured, as custom.
    custom_allergens: [...new Set([...row.customAllergens, ...row.allergens.filter((a) => !isAllergen(a))])].sort(),
    budget: row.budget ?? null,
    address: { text: row.addressText, city: row.city, lat: row.lat, lng: row.lng },
    updated_at: row.updatedAt.toISOString(),
  };
}

export async function loadProfile(db: DbExecutor, userId: string, opts: { forUpdate?: boolean } = {}): Promise<Profile | null> {
  const q = db.select().from(profiles).where(eq(profiles.userId, userId)).limit(1);
  const rows = opts.forUpdate ? await q.for('update') : await q;
  return rows[0] ? profileFromRow(rows[0]) : null;
}

export interface ProfileFields {
  diet: Diet;
  allergens: Allergen[];
  customAllergens: string[];
  budget: number | null;
  city: City;
  addressText: string;
  lat: number;
  lng: number;
  warnings: Warning[];
}

export function addressControlError() {
  return err('VALIDATION_ERROR', 'address_text must not contain control characters.', { details: { field: 'address_text' } });
}

export function budgetError() {
  return err('VALIDATION_ERROR', `Budget must be a whole number of rupees from 1 to ${MAX_BUDGET}, or null for no budget.`, {
    details: { field: 'budget' },
  });
}

/**
 * Normalise a new user's profile: diet and city aliases, allergen synonyms,
 * budget. UNKNOWN_DIET / UNKNOWN_CITY / VALIDATION_ERROR on bad values. The
 * address is the city centre unless an address text is given.
 */
export function resolveNewProfile(input: {
  diet: unknown;
  allergens?: readonly unknown[] | null;
  city?: unknown;
  budget?: unknown;
  addressText?: unknown;
}): Result<ProfileFields> {
  if (typeof input.diet !== 'string') return err('VALIDATION_ERROR', 'diet is required.', { details: { field: 'diet' } });
  const diet = normaliseDiet(input.diet);
  if (!diet) {
    return err('UNKNOWN_DIET', `Unknown diet "${input.diet.slice(0, 40)}". Use veg, jain, eggetarian or nonveg.`, {
      details: { field: 'diet', accepted: [...DIETS] },
    });
  }
  let city: City = DEFAULT_CITY;
  if (input.city != null) {
    if (typeof input.city !== 'string') return err('VALIDATION_ERROR', 'city must be a string.', { details: { field: 'city' } });
    if (input.city.trim() !== '') {
      const c = normaliseCity(input.city);
      if (!c) {
        return err('UNKNOWN_CITY', `Unknown city "${input.city.slice(0, 40)}". We deliver in ${CITIES.join(', ')}.`, {
          details: { field: 'city', accepted: [...CITIES] },
        });
      }
      city = c;
    }
  }
  const budget = input.budget ?? null;
  if (budget !== null && !isValidBudget(budget)) return budgetError();
  if (input.allergens != null && !Array.isArray(input.allergens)) {
    return err('VALIDATION_ERROR', 'allergens must be a list of strings.', { details: { field: 'allergens' } });
  }
  const strings = (input.allergens ?? []).filter((a): a is string => typeof a === 'string');
  const norm = normaliseAllergens(strings);
  const addressText = typeof input.addressText === 'string' ? input.addressText.trim() : '';
  if (addressText.length > MAX_ADDRESS_LENGTH) {
    return err('VALIDATION_ERROR', `address_text is longer than ${MAX_ADDRESS_LENGTH} characters.`, { details: { field: 'address_text' } });
  }
  if (hasControlChars(addressText)) return addressControlError();
  const [lat, lng] = CITY_CENTRE[city];
  return ok({
    diet,
    allergens: norm.allergens,
    customAllergens: norm.custom,
    budget: budget as number | null,
    city,
    addressText: addressText || cityCentreText(city),
    lat,
    lng,
    warnings: norm.warnings,
  });
}
