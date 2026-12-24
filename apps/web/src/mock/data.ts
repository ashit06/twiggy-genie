import {
  CITY_CENTRE,
  ROAD_FACTOR,
  SPEED_KMPH,
  isDescriptionFlagged,
  safeDescription,
  type City,
  type Dish,
  type Restaurant,
} from '@twiggy/contracts';
// Loaded as text so the type checker never has to infer the 3,000-row JSON.
import restaurantsRaw from '../../../../data/restaurants.json?raw';
import dishesRaw from '../../../../data/dishes.json?raw';

// MOCK ONLY (dev and tests). The real catalogue is served by the catalogue module.
// Dataset text is data: the raw description is read only to compute the
// flag, then dropped. Every restaurant leaves here with the rebuilt safe text.

interface RawRestaurant extends Omit<Restaurant, 'description' | 'description_flagged'> {
  description: string;
}

export const restaurants: Restaurant[] = (JSON.parse(restaurantsRaw) as RawRestaurant[]).map((r) => {
  const { description: raw, ...rest } = r;
  return {
    ...rest,
    description: safeDescription(r.cuisine, r.city),
    description_flagged: isDescriptionFlagged(raw, r.cuisine, r.city),
  };
});

export const dishes: Dish[] = JSON.parse(dishesRaw) as Dish[];

export const restaurantById = new Map(restaurants.map((r) => [r.id, r]));
export const dishById = new Map(dishes.map((d) => [d.id, d]));
export const dishesByRestaurant = new Map<string, Dish[]>();
for (const d of dishes) {
  const list = dishesByRestaurant.get(d.restaurant_id) ?? [];
  list.push(d);
  dishesByRestaurant.set(d.restaurant_id, list);
}

export function cityCentre(city: City): { lat: number; lng: number } {
  const [lat, lng] = CITY_CENTRE[city];
  return { lat, lng };
}

function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.sqrt(h));
}

export function travelMinutes(from: { lat: number; lng: number }, to: { lat: number; lng: number }): number {
  return Math.ceil(((haversineKm(from, to) * ROAD_FACTOR) / SPEED_KMPH) * 60);
}
