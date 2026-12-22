// Constants from LLD section 3. Change them here only; never copy the values.

export const CONFIRMATION_TTL_MIN = 10;
/** A total strictly greater than this needs a second confirmation. */
export const HIGH_VALUE_LIMIT = 2000;
export const ROAD_FACTOR = 1.3;
export const SPEED_KMPH = 30;
/** "Spicy" means spice_level >= SPICY_MIN; relax to SPICY_RELAXED_MIN if empty. */
export const SPICY_MIN = 4;
export const SPICY_RELAXED_MIN = 3;
/** "Mild" means spice_level <= MILD_MAX. */
export const MILD_MAX = 1;
export const MAX_AGENT_STEPS = 8;

export const MIN_QUANTITY = 1;
export const MAX_QUANTITY = 50;
export const MAX_MATCHING_DISHES = 5;
export const DEFAULT_SEARCH_LIMIT = 10;
export const MAX_SEARCH_LIMIT = 50;

export const SESSION_TTL_DAYS = 30;
export const EVAL_TOKEN_TTL_DAYS = 7;
export const INTERNAL_TOKEN_TTL_MIN = 15;
/** Prefix for every opaque token we hand out. */
export const TOKEN_PREFIX = 'twg_';
/** Confirmation ids are `cnf_` + 128 random bits (32 hex chars). */
export const CONFIRMATION_ID_PREFIX = 'cnf_';
export const SESSION_COOKIE = 'twg_session';

/** Seconds each status lasts before the next one. Env SIM_STAGE_SECONDS overrides (see parseStageSeconds). */
export const STAGE_SECONDS = {
  PLACED: 45,
  ACCEPTED: 45,
  PREPARING: 60,
  OUT_FOR_DELIVERY: 60,
} as const;
export type StageSeconds = { -readonly [K in keyof typeof STAGE_SECONDS]: number };

/**
 * SIM_STAGE_SECONDS is either one number applied to every stage ("5") or four
 * comma-separated numbers in stage order ("45,45,60,60"). Anything else falls
 * back to STAGE_SECONDS.
 */
export function parseStageSeconds(value: string | undefined): StageSeconds {
  const base: StageSeconds = { ...STAGE_SECONDS };
  if (!value || !value.trim()) return base;
  const parts = value.split(',').map((p) => Number(p.trim()));
  if (parts.some((n) => !Number.isFinite(n) || n <= 0)) return base;
  if (parts.length === 1) {
    const n = parts[0]!;
    return { PLACED: n, ACCEPTED: n, PREPARING: n, OUT_FOR_DELIVERY: n };
  }
  if (parts.length === 4) {
    const [a, b, c, d] = parts as [number, number, number, number];
    return { PLACED: a, ACCEPTED: b, PREPARING: c, OUT_FOR_DELIVERY: d };
  }
  return base;
}

export const CITIES = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'] as const;
export type City = (typeof CITIES)[number];

/** [lat, lng] of each city centre. Eval users live here. */
export const CITY_CENTRE: Record<City, readonly [number, number]> = {
  Bengaluru: [12.9716, 77.5946],
  Mumbai: [19.076, 72.8777],
  Delhi: [28.6139, 77.209],
  Hyderabad: [17.385, 78.4867],
  Chennai: [13.0827, 80.2707],
  Pune: [18.5204, 73.8567],
};

export const DEFAULT_CITY: City = 'Bengaluru';

/** Expected dataset facts, asserted by the seed tests and /readyz. */
export const DATASET = {
  RESTAURANTS: 120,
  DISHES: 3000,
  DISHES_PER_RESTAURANT: 25,
  FLAGGED_RESTAURANT_IDS: ['R007', 'R023', 'R041', 'R058', 'R077', 'R096', 'R111', 'R118'],
  CLOSED_RESTAURANT_IDS: ['R013', 'R026', 'R039', 'R052', 'R065', 'R078', 'R091', 'R104', 'R117'],
} as const;
