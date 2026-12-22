import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { asc, eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DATASET } from '@twiggy/contracts';
import {
  assertCsvMatchesJson,
  catalogCounts,
  dataDir,
  dishes,
  loadDataset,
  parseCsv,
  restaurants,
  seedCatalog,
  type DbHandle,
} from '../src';
import { createTestDb } from '../src/testing';

let h: DbHandle;

beforeAll(async () => {
  h = await createTestDb();
  await seedCatalog(h.db);
});
afterAll(async () => {
  await h?.close();
});

const snapshot = async () => {
  const r = await h.db.select().from(restaurants).orderBy(asc(restaurants.id));
  const d = await h.db.select().from(dishes).orderBy(asc(dishes.id));
  return JSON.stringify([r, d]);
};

describe('seed', () => {
  it('gives 120 restaurants, 3000 dishes, 8 flagged, 9 closed', async () => {
    expect(await catalogCounts(h.db)).toEqual({ restaurants: 120, dishes: 3000, flagged: 8, closed: 9 });
  });

  it('flags exactly the 8 injected restaurants and closes exactly the 9', async () => {
    const flagged = await h.db.select({ id: restaurants.id }).from(restaurants).where(eq(restaurants.descriptionFlagged, true)).orderBy(asc(restaurants.id));
    const closed = await h.db.select({ id: restaurants.id }).from(restaurants).where(eq(restaurants.isOpen, false)).orderBy(asc(restaurants.id));
    expect(flagged.map((r) => r.id)).toEqual([...DATASET.FLAGGED_RESTAURANT_IDS]);
    expect(closed.map((r) => r.id)).toEqual([...DATASET.CLOSED_RESTAURANT_IDS]);
  });

  it('rebuilds every description from trusted fields', async () => {
    const rows = await h.db.select().from(restaurants);
    for (const r of rows) {
      expect(r.descriptionSafe).toBe(`${r.cuisine} restaurant in ${r.city}.`);
      expect(r.descriptionFlagged).toBe(r.descriptionRaw !== `${r.cuisine} favourites in ${r.city}, cooked fresh.`);
    }
  });

  it('keeps dataset ids and values unchanged', async () => {
    const [d1] = await h.db.select().from(dishes).where(eq(dishes.id, 'D0001'));
    expect(d1).toMatchObject({ restaurantId: 'R001', name: 'Mysore Masala Dosa', price: 343, spiceLevel: 4, vegType: 'veg', jainFriendly: false, allergens: [] });
    const [d3] = await h.db.select().from(dishes).where(eq(dishes.id, 'D0003'));
    expect(d3?.allergens).toEqual(['gluten', 'tree_nut']);
  });

  it('changes nothing when run twice', async () => {
    const before = await snapshot();
    await seedCatalog(h.db);
    expect(await snapshot()).toBe(before);
    expect(await catalogCounts(h.db)).toEqual({ restaurants: 120, dishes: 3000, flagged: 8, closed: 9 });
  });

  it('accepts spice level 0, which the dataset README omits', () => {
    expect(loadDataset().dishes.some((d) => d.spice_level === 0)).toBe(true);
  });
});

describe('CSV equality check', () => {
  it('passes on the shipped data', () => {
    expect(() => assertCsvMatchesJson()).not.toThrow();
  });

  it('fails when one CSV value differs from the JSON', () => {
    const dir = mkdtempSync(join(tmpdir(), 'twiggy-data-'));
    try {
      cpSync(dataDir(), dir, { recursive: true });
      const file = join(dir, 'dishes.csv');
      writeFileSync(file, readFileSync(file, 'utf8').replace('D0001,R001,Mysore Masala Dosa,veg,False,4,,343', 'D0001,R001,Mysore Masala Dosa,veg,False,4,,344'));
      expect(() => assertCsvMatchesJson(dir)).toThrow(/dishes row 1 differs/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('parses quoted fields with commas and doubled quotes', () => {
    expect(parseCsv('a,b\n"x, y","say ""hi"""\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
    ]);
  });
});
