import { ROAD_FACTOR, SPEED_KMPH, type Eta } from '@twiggy/contracts';

// ETA (LLD 3). travel = ceil(haversineKm * ROAD_FACTOR / SPEED_KMPH * 60).
// Dish ETA = prep + travel. Cart ETA = max(prep) + travel (kitchens cook in parallel).

export interface LatLng {
  lat: number;
  lng: number;
}

const EARTH_RADIUS_KM = 6371;
const rad = (deg: number) => (deg * Math.PI) / 180;

export function haversineKm(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS_KM * Math.asin(Math.min(1, Math.sqrt(h)));
}

export function travelMinutes(from: LatLng, to: LatLng): number {
  return Math.ceil(((haversineKm(from, to) * ROAD_FACTOR) / SPEED_KMPH) * 60);
}

export function computeEta(from: LatLng, to: LatLng, prepMinutes: number): Eta {
  const travel = travelMinutes(from, to);
  return { prep: prepMinutes, travel, total: prepMinutes + travel };
}

/** Cart ETA: the slowest dish decides prep time. Null for an empty list. */
export function cartEta(from: LatLng, to: LatLng, prepMinutes: readonly number[]): Eta | null {
  if (!prepMinutes.length) return null;
  return computeEta(from, to, Math.max(...prepMinutes));
}
