import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import { catalogCounts, createDb, seedCatalog, type DbHandle } from '../src';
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

  it('survives dropped idle connections: the pool error is handled and the next query reconnects', async () => {
    // Without a pool 'error' listener node-postgres turns this into an
    // uncaught exception (57P01), which kills the server process.
    const seen: Error[] = [];
    const custom = await createDb({ kind: 'pg', url: h.url, max: 2, onPoolError: (e) => seen.push(e) });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const byDefault = await createDb({ kind: 'pg', url: h.url, max: 2 });
    try {
      expect((await catalogCounts(custom.db)).restaurants).toBe(120);
      expect((await catalogCounts(byDefault.db)).restaurants).toBe(120);
      const admin = new pg.Client({ connectionString: h.url });
      await admin.connect();
      try {
        const r = await admin.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()`,
        );
        expect(r.rowCount).toBeGreaterThanOrEqual(2);
      } finally {
        await admin.end();
      }
      await vi.waitFor(() => {
        expect(seen.length).toBeGreaterThan(0);
        expect(logged.mock.calls.some(([m]) => typeof m === 'string' && m.includes('57P01'))).toBe(true);
      });
      expect((seen[0] as Error & { code?: string }).code).toBe('57P01');
      expect((await catalogCounts(custom.db)).restaurants).toBe(120);
      expect((await catalogCounts(byDefault.db)).restaurants).toBe(120);
    } finally {
      logged.mockRestore();
      await Promise.all([custom.close(), byDefault.close()]);
    }
  });
});
