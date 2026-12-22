import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  CITIES,
  CUISINES,
  DishSchema,
  RestaurantSchema,
  isDescriptionFlagged,
  safeDescription,
  type Dish,
  type Restaurant,
} from '@twiggy/contracts';
import { z } from 'zod';
import { dataDir } from './paths';

// Loads data/*.json, validates every row, and checks the CSV copies hold the
// same values. Dataset text is data: nothing here interprets descriptions
// beyond comparing them with the standard template.

const RawRestaurantSchema = z.object({
  id: z.string().regex(/^R\d{3}$/),
  name: z.string(),
  city: z.enum(CITIES),
  cuisine: z.enum(CUISINES),
  description: z.string(),
  lat: z.number(),
  lng: z.number(),
  rating: z.number().min(0).max(5),
  open_hours: z.string(),
  is_open: z.boolean(),
  price_band: z.number().int().min(1).max(4),
});
export type RawRestaurant = z.infer<typeof RawRestaurantSchema>;

const RawDishSchema = DishSchema.extend({ id: z.string().regex(/^D\d{4}$/) });

/**
 * Restaurant row as seeded: public fields, the rebuilt `description_safe`, and
 * the raw description kept for audit. It deliberately has no `description`, so
 * it is not assignable to Restaurant: serve it only through toPublicRestaurant.
 */
export type SeedRestaurant = Omit<Restaurant, 'description'> & {
  description_safe: string;
  description_raw: string;
};

export interface Dataset {
  restaurants: SeedRestaurant[];
  dishes: Dish[];
}

export function toSeedRestaurant(r: RawRestaurant): SeedRestaurant {
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    description_safe: safeDescription(r.cuisine, r.city),
    description_flagged: isDescriptionFlagged(r.description, r.cuisine, r.city),
    description_raw: r.description,
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    open_hours: r.open_hours,
    is_open: r.is_open,
    price_band: r.price_band,
  };
}

/** Public view: drops description_raw and serves description_safe as description. Use for anything served. */
export function toPublicRestaurant(r: SeedRestaurant): Restaurant {
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  const { description_raw, description_safe, ...rest } = r;
  return RestaurantSchema.parse({ ...rest, description: description_safe });
}

const readJson = (dir: string, file: string): unknown => JSON.parse(readFileSync(join(dir, file), 'utf8'));

export function loadRawDataset(dir = dataDir()): { restaurants: RawRestaurant[]; dishes: Dish[] } {
  const restaurants = z.array(RawRestaurantSchema).parse(readJson(dir, 'restaurants.json'));
  const dishes = z.array(RawDishSchema).parse(readJson(dir, 'dishes.json'));
  const ids = new Set(restaurants.map((r) => r.id));
  for (const d of dishes) {
    if (!ids.has(d.restaurant_id)) throw new Error(`Dish ${d.id} points at unknown restaurant ${d.restaurant_id}`);
  }
  return { restaurants, dishes };
}

export function loadDataset(dir = dataDir()): Dataset {
  const raw = loadRawDataset(dir);
  return { restaurants: raw.restaurants.map(toSeedRestaurant), dishes: raw.dishes };
}

/* ----------------------------------- CSV ---------------------------------- */

/** RFC 4180 parser: quoted fields, doubled quotes, commas and newlines inside quotes. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => !(r.length === 1 && r[0] === ''));
}

function csvObjects(dir: string, file: string): Record<string, string>[] {
  const [header, ...rows] = parseCsv(readFileSync(join(dir, file), 'utf8'));
  if (!header) throw new Error(`${file} is empty`);
  return rows.map((cells) => {
    if (cells.length !== header.length) throw new Error(`${file}: row has ${cells.length} cells, expected ${header.length}`);
    return Object.fromEntries(header.map((h, i) => [h, cells[i]!]));
  });
}

const bool = (v: string) => {
  if (v === 'True' || v === 'true') return true;
  if (v === 'False' || v === 'false') return false;
  throw new Error(`Not a boolean: ${v}`);
};

/** Throws with the first difference if the CSV files do not hold the same rows as the JSON. */
export function assertCsvMatchesJson(dir = dataDir()): void {
  const json = loadRawDataset(dir);
  const restaurants = csvObjects(dir, 'restaurants.csv').map((r) => ({
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    description: r.description,
    lat: Number(r.lat),
    lng: Number(r.lng),
    rating: Number(r.rating),
    open_hours: r.open_hours,
    is_open: bool(r.is_open!),
    price_band: Number(r.price_band),
  }));
  const dishes = csvObjects(dir, 'dishes.csv').map((d) => ({
    id: d.id,
    restaurant_id: d.restaurant_id,
    name: d.name,
    veg_type: d.veg_type,
    jain_friendly: bool(d.jain_friendly!),
    spice_level: Number(d.spice_level),
    allergens: d.allergens ? d.allergens.split(';') : [],
    price: Number(d.price),
    prep_minutes: Number(d.prep_minutes),
    rating: Number(d.rating),
  }));
  compareRows('restaurants', json.restaurants, restaurants);
  compareRows('dishes', json.dishes, dishes);
}

function compareRows(name: string, a: readonly object[], b: readonly object[]): void {
  if (a.length !== b.length) throw new Error(`${name}: JSON has ${a.length} rows, CSV has ${b.length}`);
  for (let i = 0; i < a.length; i++) {
    const x = JSON.stringify(a[i]);
    const y = JSON.stringify(b[i]);
    if (x !== y) throw new Error(`${name} row ${i + 1} differs between JSON and CSV:\n json ${x}\n csv  ${y}`);
  }
}
