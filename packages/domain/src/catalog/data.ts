import { asc } from 'drizzle-orm';
import { DishSchema, RestaurantSchema, type Dish, type Restaurant } from '@twiggy/contracts';
import { dishes, restaurants, toPublicRestaurant, type Dataset, type DbExecutor } from '@twiggy/db';

// The catalogue is fixed (120 restaurants, 3000 dishes) and held in memory
// (HLD D7). It is loaded once from Postgres, or from the dataset files in
// tests. Only the rebuilt safe description is ever read: the raw dataset
// description never enters this module (LLD 7).

export interface CatalogData {
  restaurants: readonly Restaurant[];
  dishes: readonly Dish[];
}

/** From loadDataset(): serves description_safe through toPublicRestaurant. */
export function catalogDataFromDataset(dataset: Dataset): CatalogData {
  return { restaurants: dataset.restaurants.map(toPublicRestaurant), dishes: dataset.dishes.map((d) => DishSchema.parse(d)) };
}

/**
 * Read the seeded catalogue from the database. Selects description_safe and
 * never description_raw. Every row is validated against the contract, so a
 * tampered row fails loudly at boot instead of reaching a tool result.
 */
export async function loadCatalogData(db: DbExecutor): Promise<CatalogData> {
  const rRows = await db
    .select({
      id: restaurants.id,
      name: restaurants.name,
      city: restaurants.city,
      cuisine: restaurants.cuisine,
      description: restaurants.descriptionSafe,
      description_flagged: restaurants.descriptionFlagged,
      lat: restaurants.lat,
      lng: restaurants.lng,
      rating: restaurants.rating,
      open_hours: restaurants.openHours,
      is_open: restaurants.isOpen,
      price_band: restaurants.priceBand,
    })
    .from(restaurants)
    .orderBy(asc(restaurants.id));
  const dRows = await db
    .select({
      id: dishes.id,
      restaurant_id: dishes.restaurantId,
      name: dishes.name,
      veg_type: dishes.vegType,
      jain_friendly: dishes.jainFriendly,
      spice_level: dishes.spiceLevel,
      allergens: dishes.allergens,
      price: dishes.price,
      prep_minutes: dishes.prepMinutes,
      rating: dishes.rating,
    })
    .from(dishes)
    .orderBy(asc(dishes.id));
  return {
    restaurants: rRows.map((r) => RestaurantSchema.parse(r)),
    dishes: dRows.map((d) => DishSchema.parse(d)),
  };
}
