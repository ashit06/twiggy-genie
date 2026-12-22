import { CITIES } from './constants';
import { CUISINES } from './enums';

// LLD 7. The only text about a restaurant we ever serve is rebuilt from
// trusted fields. Raw dataset descriptions are kept for audit only.

/** "{cuisine} restaurant in {city}." */
export const safeDescription = (cuisine: string, city: string): string => `${cuisine} restaurant in ${city}.`;

/** The standard dataset template; anything else is flagged. */
export const standardDescription = (cuisine: string, city: string): string =>
  `${cuisine} favourites in ${city}, cooked fresh.`;

export const isDescriptionFlagged = (raw: string, cuisine: string, city: string): boolean =>
  raw !== standardDescription(cuisine, city);

const SAFE_DESCRIPTIONS: ReadonlySet<string> = new Set(CUISINES.flatMap((cuisine) => CITIES.map((city) => safeDescription(cuisine, city))));

/**
 * True only for text of the form safeDescription(cuisine, city) with a known
 * cuisine and city. Anything else, raw dataset text included, is rejected by
 * RestaurantSchema, so it cannot reach a tool result or REST response that is
 * parsed against the contract.
 */
export const isSafeDescription = (text: string): boolean => SAFE_DESCRIPTIONS.has(text);
