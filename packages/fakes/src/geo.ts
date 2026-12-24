import { ROAD_FACTOR, SPEED_KMPH, type Eta } from '@twiggy/contracts';

// FAKE helper. the catalogue module owns the real ETA in packages/domain/src/catalog.

export function haversineKm(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const R = 6371;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

export function travelMinutes(from: { lat: number; lng: number }, to: { lat: number; lng: number }): number {
  return Math.ceil(((haversineKm(from, to) * ROAD_FACTOR) / SPEED_KMPH) * 60);
}

export function eta(from: { lat: number; lng: number }, to: { lat: number; lng: number }, prep: number): Eta {
  const travel = travelMinutes(from, to);
  return { prep, travel, total: prep + travel };
}
