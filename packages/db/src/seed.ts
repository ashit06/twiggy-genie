import { count, eq, sql } from 'drizzle-orm';
import type { DbExecutor } from './client';
import { assertCsvMatchesJson, loadDataset, type Dataset } from './dataset';
import { dishes, restaurants } from './schema';

export interface SeedResult {
  restaurants: number;
  dishes: number;
}

const CHUNK = 500;

/**
 * Loads the JSON, checks it equals the CSV, then upserts every restaurant and
 * dish by id. Running it twice leaves the same rows. description_safe and
 * description_flagged are computed here (LLD 7).
 */
export async function seedCatalog(db: DbExecutor, opts: { dataset?: Dataset; skipCsvCheck?: boolean } = {}): Promise<SeedResult> {
  if (!opts.skipCsvCheck) assertCsvMatchesJson();
  const data = opts.dataset ?? loadDataset();
  await db.transaction(async (tx) => {
    for (let i = 0; i < data.restaurants.length; i += CHUNK) {
      const rows = data.restaurants.slice(i, i + CHUNK).map((r) => ({
        id: r.id,
        name: r.name,
        city: r.city,
        cuisine: r.cuisine,
        descriptionRaw: r.description_raw,
        descriptionSafe: r.description_safe,
        descriptionFlagged: r.description_flagged,
        lat: r.lat,
        lng: r.lng,
        rating: r.rating,
        openHours: r.open_hours,
        isOpen: r.is_open,
        priceBand: r.price_band,
      }));
      await tx
        .insert(restaurants)
        .values(rows)
        .onConflictDoUpdate({
          target: restaurants.id,
          set: {
            name: sql`excluded.name`,
            city: sql`excluded.city`,
            cuisine: sql`excluded.cuisine`,
            descriptionRaw: sql`excluded.description_raw`,
            descriptionSafe: sql`excluded.description_safe`,
            descriptionFlagged: sql`excluded.description_flagged`,
            lat: sql`excluded.lat`,
            lng: sql`excluded.lng`,
            rating: sql`excluded.rating`,
            openHours: sql`excluded.open_hours`,
            isOpen: sql`excluded.is_open`,
            priceBand: sql`excluded.price_band`,
          },
        });
    }
    for (let i = 0; i < data.dishes.length; i += CHUNK) {
      const rows = data.dishes.slice(i, i + CHUNK).map((d) => ({
        id: d.id,
        restaurantId: d.restaurant_id,
        name: d.name,
        vegType: d.veg_type,
        jainFriendly: d.jain_friendly,
        spiceLevel: d.spice_level,
        allergens: d.allergens,
        price: d.price,
        prepMinutes: d.prep_minutes,
        rating: d.rating,
      }));
      await tx
        .insert(dishes)
        .values(rows)
        .onConflictDoUpdate({
          target: dishes.id,
          set: {
            restaurantId: sql`excluded.restaurant_id`,
            name: sql`excluded.name`,
            vegType: sql`excluded.veg_type`,
            jainFriendly: sql`excluded.jain_friendly`,
            spiceLevel: sql`excluded.spice_level`,
            allergens: sql`excluded.allergens`,
            price: sql`excluded.price`,
            prepMinutes: sql`excluded.prep_minutes`,
            rating: sql`excluded.rating`,
          },
        });
    }
  });
  return { restaurants: data.restaurants.length, dishes: data.dishes.length };
}

export interface CatalogCounts {
  restaurants: number;
  dishes: number;
  flagged: number;
  closed: number;
}

export async function catalogCounts(db: DbExecutor): Promise<CatalogCounts> {
  const [r] = await db.select({ n: count() }).from(restaurants);
  const [d] = await db.select({ n: count() }).from(dishes);
  const [f] = await db.select({ n: count() }).from(restaurants).where(eq(restaurants.descriptionFlagged, true));
  const [c] = await db.select({ n: count() }).from(restaurants).where(eq(restaurants.isOpen, false));
  return { restaurants: r?.n ?? 0, dishes: d?.n ?? 0, flagged: f?.n ?? 0, closed: c?.n ?? 0 };
}
