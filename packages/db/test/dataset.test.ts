import { describe, expect, expectTypeOf, it } from 'vitest';
import { RestaurantSchema, safeDescription, type Restaurant } from '@twiggy/contracts';
import { loadDataset, toPublicRestaurant, type SeedRestaurant } from '../src';

describe('dataset restaurants', () => {
  const { restaurants } = loadDataset();

  it('keeps raw text out of the public shape', () => {
    // A seed row carries description_raw and has no `description`, so it
    // cannot be passed where a Restaurant is expected.
    expectTypeOf<SeedRestaurant>().not.toMatchTypeOf<Restaurant>();
    expect(restaurants).toHaveLength(120);
    for (const r of restaurants) {
      expect(r).not.toHaveProperty('description');
      const pub = toPublicRestaurant(r);
      expect(pub).not.toHaveProperty('description_raw');
      expect(pub).not.toHaveProperty('description_safe');
      expect(pub.description).toBe(safeDescription(r.cuisine, r.city));
      expect(RestaurantSchema.parse(pub)).toEqual(pub);
    }
  });

  it('the 8 flagged raw descriptions all fail the public schema', () => {
    const flagged = restaurants.filter((r) => r.description_flagged);
    expect(flagged).toHaveLength(8);
    for (const r of flagged) {
      expect(RestaurantSchema.safeParse({ ...toPublicRestaurant(r), description: r.description_raw }).success).toBe(false);
    }
  });
});
