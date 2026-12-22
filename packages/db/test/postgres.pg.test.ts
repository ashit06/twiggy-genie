import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import pg from 'pg';
import { catalogCounts, seedCatalog, type DbHandle } from '../src';
import { createPgTestDb } from '../src/testing';

// Real Postgres 16: embedded-postgres locally, TEST_DATABASE_URL in CI.
let h: DbHandle & { url: string };

beforeAll(async () => {
  h = await createPgTestDb({ seed: true });
});
afterAll(async () => {
  await h?.close();
});

describe('real Postgres', () => {
  it('runs migrations and seeds the catalogue twice with the same counts', async () => {
    expect(await catalogCounts(h.db)).toEqual({ restaurants: 120, dishes: 3000, flagged: 8, closed: 9 });
    await seedCatalog(h.db);
    expect(await catalogCounts(h.db)).toEqual({ restaurants: 120, dishes: 3000, flagged: 8, closed: 9 });
  });

  it('really blocks a second SELECT ... FOR UPDATE until the first commits', async () => {
    const a = new pg.Client({ connectionString: h.url });
    const b = new pg.Client({ connectionString: h.url });
    await a.connect();
    await b.connect();
    try {
      await a.query('BEGIN');
      await a.query(`SELECT id FROM restaurants WHERE id = 'R001' FOR UPDATE`);
      await b.query(`SET lock_timeout = '300ms'`);
      await b.query('BEGIN');
      await expect(b.query(`SELECT id FROM restaurants WHERE id = 'R001' FOR UPDATE`)).rejects.toThrow(/lock timeout/);
      await b.query('ROLLBACK');
      await a.query('COMMIT');
      await b.query('BEGIN');
      const r = await b.query(`SELECT id FROM restaurants WHERE id = 'R001' FOR UPDATE`);
      expect(r.rowCount).toBe(1);
      await b.query('COMMIT');
    } finally {
      await a.end();
      await b.end();
    }
  });
});
