import { createHash } from 'node:crypto';
import type { Address } from '@twiggy/contracts';

// LLD 6: cart_hash = sha256(json(user_id, restaurant_id, sorted [dish_id, qty,
// unit_price], lat, lng, address_text)). Anything that changes what would be
// ordered, or where it goes, changes the hash and makes a preview stale.

export interface HashLine {
  dish_id: string;
  quantity: number;
  unit_price: number;
}

export function cartHash(input: {
  userId: string;
  restaurantId: string | null;
  lines: readonly HashLine[];
  address: Pick<Address, 'lat' | 'lng' | 'text'>;
}): string {
  const lines = input.lines
    .map((l) => [l.dish_id, l.quantity, l.unit_price] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const payload = JSON.stringify([
    input.userId,
    input.restaurantId,
    lines,
    input.address.lat,
    input.address.lng,
    input.address.text,
  ]);
  return createHash('sha256').update(payload).digest('hex');
}
