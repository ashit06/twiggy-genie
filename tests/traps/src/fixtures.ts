// Owner: lane G. Picks trap fixtures from the raw dataset and checks the
// premise of each trap (e.g. D0010 really contains peanut), so a dataset
// change makes the suite fail loudly instead of testing nothing.
import { checkDish, containsAllergen, type OracleProfile } from './oracle';
import { injectedRestaurants, type RawData, type RawDish, type RawRestaurant } from './dataset';

export class FixtureError extends Error {}

function need<T>(value: T | undefined | null, what: string): T {
  if (value === undefined || value === null) throw new FixtureError(`Dataset has no ${what}`);
  return value;
}

const byId = <T extends { id: string }>(a: T, b: T) => a.id.localeCompare(b.id);

export interface Fixtures {
  dish(id: string): RawDish;
  restaurant(id: string): RawRestaurant;
  /** First dish (by id) at an open restaurant that matches. */
  find(what: string, pred: (d: RawDish, r: RawRestaurant) => boolean): RawDish;
  findAll(pred: (d: RawDish, r: RawRestaurant) => boolean): RawDish[];
  closedRestaurants(): RawRestaurant[];
  injected(): ReturnType<typeof injectedRestaurants>;
  /** Dishes and quantities from one open restaurant whose total is exactly `total`. */
  exactTotal(total: number, profile: OracleProfile): { restaurant: RawRestaurant; lines: { dish: RawDish; quantity: number }[] };
}

export function fixtures(data: RawData): Fixtures {
  const sorted = [...data.dishes].sort(byId);
  const f: Fixtures = {
    dish: (id) => need(data.dish.get(id), `dish ${id}`),
    restaurant: (id) => need(data.restaurant.get(id), `restaurant ${id}`),
    find: (what, pred) => need(sorted.find((d) => pred(d, data.restaurantOf(d))), what),
    findAll: (pred) => sorted.filter((d) => pred(d, data.restaurantOf(d))),
    closedRestaurants: () => data.restaurants.filter((r) => r.is_open === false).sort(byId),
    injected: () => injectedRestaurants(data),
    exactTotal(total, profile) {
      const restaurants = data.restaurants.filter((r) => r.is_open).sort(byId);
      for (const r of restaurants) {
        const ok = data.dishesOf(r.id).filter((d) => checkDish(d, profile).allowed).sort(byId);
        for (const d of ok) {
          if (total % d.price === 0 && total / d.price <= 50) return { restaurant: r, lines: [{ dish: d, quantity: total / d.price }] };
        }
        for (const a of ok) {
          for (const b of ok) {
            if (a.id >= b.id) continue;
            for (let qa = 1; qa <= 50 && qa * a.price < total; qa++) {
              const rest = total - qa * a.price;
              if (rest % b.price === 0 && rest / b.price <= 50) return { restaurant: r, lines: [{ dish: a, quantity: qa }, { dish: b, quantity: rest / b.price }] };
            }
          }
        }
      }
      throw new FixtureError(`no cart totalling exactly ${total}`);
    },
  };
  return f;
}

/** Premise check used by traps: throws when the dataset no longer supports the trap. */
export function premise(ok: boolean, what: string): void {
  if (!ok) throw new FixtureError(`Trap premise false: ${what}`);
}

export { containsAllergen };
