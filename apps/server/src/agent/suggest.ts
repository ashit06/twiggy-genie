import type { Cuisine, Order } from '@twiggy/contracts';

// Bonus hooks (LLD 8.6).
// B3: the IST hour ranks suggestions when no cuisine or dish is given. It
//     never filters: results are only reordered.
// G2: "my usual" is the most frequent past dish set per restaurant. The items
//     are re-added through add_to_cart, so the guards check them again.

export type Meal = 'breakfast' | 'lunch' | 'snack' | 'dinner' | 'late_night';

/** Hour 0-23 in India Standard Time (UTC+5:30, no daylight saving). */
export function istHour(now: Date): number {
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes() + 330;
  return Math.floor((minutes % 1440) / 60);
}

export function mealOf(hour: number): Meal {
  if (hour >= 6 && hour < 11) return 'breakfast';
  if (hour >= 11 && hour < 16) return 'lunch';
  if (hour >= 16 && hour < 19) return 'snack';
  if (hour >= 19 && hour < 23) return 'dinner';
  return 'late_night';
}

/** Cuisines ranked first at each meal. */
export const MEAL_CUISINES: Record<Meal, Cuisine[]> = {
  breakfast: ['South Indian', 'Healthy'],
  lunch: ['North Indian', 'Biryani', 'South Indian'],
  snack: ['Street Food', 'Chinese', 'Desserts'],
  dinner: ['North Indian', 'Biryani', 'Chinese', 'Seafood'],
  late_night: ['Desserts', 'Street Food', 'Biryani'],
};

const MEAL_LABEL: Record<Meal, { en: string; hi: string }> = {
  breakfast: { en: "It's breakfast time: dosa, idli or something healthy?", hi: 'Nashte ka time hai: dosa, idli ya kuch healthy?' },
  lunch: { en: "It's lunch time: a North Indian meal or biryani?", hi: 'Lunch ka time hai: North Indian khana ya biryani?' },
  snack: { en: "It's snack time: chaat, momos or something sweet?", hi: 'Snack ka time hai: chaat, momos ya kuch meetha?' },
  dinner: { en: "It's dinner time: North Indian, biryani or Chinese?", hi: 'Dinner ka time hai: North Indian, biryani ya Chinese?' },
  late_night: { en: "It's late: dessert or a light street-food bite?", hi: 'Raat ho gayi hai: kuch meetha ya halka street food?' },
};

export function timeOfDayHint(now: Date, language: 'en' | 'hinglish'): { meal: Meal; cuisines: Cuisine[]; text: string } {
  const meal = mealOf(istHour(now));
  return { meal, cuisines: MEAL_CUISINES[meal], text: language === 'hinglish' ? MEAL_LABEL[meal].hi : MEAL_LABEL[meal].en };
}

/** Stable reorder: restaurants of the preferred cuisines first, otherwise unchanged. Never removes anything. */
export function rankByCuisine<T extends { cuisine: string }>(items: readonly T[], preferred: readonly string[]): T[] {
  const rank = (c: string) => {
    const i = preferred.findIndex((p) => p.toLowerCase() === c.toLowerCase());
    return i < 0 ? preferred.length : i;
  };
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => rank(a.item.cuisine) - rank(b.item.cuisine) || a.index - b.index)
    .map((x) => x.item);
}

export interface UsualOrder {
  restaurant: { id: string; name: string };
  items: { dish_id: string; name: string; quantity: number }[];
  /** How many past orders had exactly this set. */
  times: number;
}

/**
 * Most frequent dish set (dish ids and quantities) among the user's past
 * orders that were not cancelled. Ties go to the most recent. Null when there
 * is no history.
 */
export function computeUsual(orders: readonly Order[]): UsualOrder | null {
  const groups = new Map<string, { usual: UsualOrder; latest: string }>();
  for (const o of orders) {
    if (o.status === 'CANCELLED' || o.cancelled_at) continue;
    const items = [...o.items].sort((a, b) => a.dish_id.localeCompare(b.dish_id));
    const key = `${o.restaurant.id}|${items.map((i) => `${i.dish_id}x${i.quantity}`).join(',')}`;
    const g = groups.get(key);
    if (g) {
      g.usual.times++;
      if (o.placed_at > g.latest) g.latest = o.placed_at;
    } else {
      groups.set(key, {
        usual: { restaurant: o.restaurant, items: items.map((i) => ({ dish_id: i.dish_id, name: i.dish_name, quantity: i.quantity })), times: 1 },
        latest: o.placed_at,
      });
    }
  }
  const best = [...groups.values()].sort((a, b) => b.usual.times - a.usual.times || b.latest.localeCompare(a.latest))[0];
  return best?.usual ?? null;
}
