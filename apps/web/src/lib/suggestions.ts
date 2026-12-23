import type { Diet } from '@twiggy/contracts';

// B3: time-of-day suggestion chips. Ranked by the hour in India (IST, UTC+5:30)
// because every restaurant is in India, whatever the browser's time zone.
// Chips only suggest a message; they never filter anything.

export type Meal = 'breakfast' | 'lunch' | 'snack' | 'dinner' | 'late';

export interface Suggestion {
  label: string;
  message: string;
}

const IST_OFFSET_MIN = 330;

export function istHour(now: Date): number {
  const minutesUtc = now.getUTCHours() * 60 + now.getUTCMinutes();
  return Math.floor(((minutesUtc + IST_OFFSET_MIN) % 1440) / 60);
}

export function mealFor(hour: number): Meal {
  if (hour >= 5 && hour < 11) return 'breakfast';
  if (hour >= 11 && hour < 16) return 'lunch';
  if (hour >= 16 && hour < 19) return 'snack';
  if (hour >= 19 && hour < 23) return 'dinner';
  return 'late';
}

export const MEAL_GREETING: Record<Meal, string> = {
  breakfast: 'Good morning. Breakfast?',
  lunch: 'Lunch time. What sounds good?',
  snack: 'Chai-time cravings?',
  dinner: 'Dinner plans?',
  late: 'Up late? Something quick.',
};

const BASE: Record<Meal, Suggestion[]> = {
  breakfast: [
    { label: 'Light South Indian breakfast', message: 'Something light and South Indian for breakfast' },
    { label: 'Healthy, under ₹250', message: 'Something healthy under 250' },
    { label: 'Mild and quick', message: 'Something mild that arrives in 30 minutes' },
  ],
  lunch: [
    { label: 'Biryani under ₹350', message: 'Biryani under 350' },
    { label: 'Filling North Indian lunch', message: 'A filling North Indian lunch' },
    { label: 'Quick, within 30 min', message: 'Something that arrives within 30 minutes' },
  ],
  snack: [
    { label: 'Street food snack', message: 'A street food snack' },
    { label: 'Spicy, under ₹200', message: 'Something spicy under 200' },
    { label: 'Something sweet', message: 'Something sweet' },
  ],
  dinner: [
    { label: 'Spicy dinner under ₹300', message: 'Something spicy under 300 for dinner' },
    { label: 'Comforting North Indian', message: 'Comforting North Indian food for dinner' },
    { label: 'Dinner for two', message: 'Dinner for two, under 700' },
  ],
  late: [
    { label: 'Quick late-night bite', message: 'A quick late-night bite' },
    { label: 'Something sweet', message: 'Something sweet' },
    { label: 'Mild and light', message: 'Something mild and light' },
  ],
};

/** Chips for this moment. "My usual" (G2) leads when the user has past orders. */
export function suggestionsFor(now: Date, opts: { diet?: Diet; hasOrders?: boolean } = {}): { meal: Meal; chips: Suggestion[] } {
  const meal = mealFor(istHour(now));
  const chips = [...BASE[meal]];
  if (opts.hasOrders) chips.unshift({ label: 'My usual', message: 'Order my usual' });
  return { meal, chips };
}
