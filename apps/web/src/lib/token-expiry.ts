import { MAX_TOKEN_TTL_MIN, type TokenInfo } from '@twiggy/contracts';

export type ExpiryUnit = 'minutes' | 'hours' | 'days' | 'months';
export const EXPIRY_UNITS: ExpiryUnit[] = ['minutes', 'hours', 'days', 'months'];

/** The ready-made choices; 'custom' shows a number and a unit, 'never' means no expiry. */
export const EXPIRY_PRESETS = {
  '1h': { label: '1 hour', value: 1, unit: 'hours' },
  '1d': { label: '1 day', value: 1, unit: 'days' },
  '7d': { label: '7 days', value: 7, unit: 'days' },
  '30d': { label: '30 days', value: 30, unit: 'days' },
  '3m': { label: '3 months', value: 3, unit: 'months' },
} as const satisfies Record<string, { label: string; value: number; unit: ExpiryUnit }>;
export type ExpiryChoice = keyof typeof EXPIRY_PRESETS | 'custom' | 'never';

const MINUTES = { minutes: 1, hours: 60, days: 1440 } as const;

/** Calendar months: 31 January plus one month is the last day of February. */
function addMonths(from: Date, months: number): Date {
  const d = new Date(from);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
  d.setUTCDate(Math.min(from.getUTCDate(), lastDay));
  return d;
}

/** Minutes from `now`, or null when the amount is not a whole number between 1 minute and 1 year. */
export function expiryMinutes(value: number, unit: ExpiryUnit, now: number): number | null {
  if (!Number.isInteger(value) || value < 1 || value > MAX_TOKEN_TTL_MIN) return null;
  const total = unit === 'months' ? Math.round((addMonths(new Date(now), value).getTime() - now) / 60_000) : value * MINUTES[unit];
  return total <= MAX_TOKEN_TTL_MIN ? total : null;
}

export function tokenState(t: Pick<TokenInfo, 'revoked_at' | 'expires_at'>, now: number): 'active' | 'expired' | 'revoked' {
  if (t.revoked_at) return 'revoked';
  return t.expires_at && Date.parse(t.expires_at) <= now ? 'expired' : 'active';
}
