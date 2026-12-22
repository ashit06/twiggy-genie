import pg from 'pg';
import { createDb, type DbHandle } from '../client';
import { seedCatalog } from '../seed';
import { startEmbeddedPostgres } from './embedded';

let selfStarted: Promise<string> | null = null;

/** TEST_DATABASE_URL when set (CI or the test:pg global setup), else start embedded-postgres once per process. */
async function serverUrl(): Promise<string> {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  // startEmbeddedPostgres registers a synchronous 'exit' handler that kills
  // the postmaster and deletes its data, so nothing outlives this process.
  selfStarted ??= startEmbeddedPostgres().then((s) => s.url);
  return selfStarted;
}

const withDatabase = (url: string, database: string) => {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
};

/**
 * A fresh database on a real Postgres server, migrated and optionally seeded.
 * Each call gets its own database, so test files never share state. close()
 * drops it. Use this for locking and concurrency tests.
 */
export async function createPgTestDb(opts: { seed?: boolean; max?: number } = {}): Promise<DbHandle & { url: string }> {
  const base = await serverUrl();
  const name = `twiggy_test_${process.pid}_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = new pg.Client({ connectionString: base });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
  const url = withDatabase(base, name);
  const handle = await createDb({ kind: 'pg', url, max: opts.max ?? 20 });
  await handle.migrate();
  if (opts.seed) await seedCatalog(handle.db, { skipCsvCheck: true });
  return {
    ...handle,
    url,
    close: async () => {
      await handle.close();
      const drop = new pg.Client({ connectionString: base });
      await drop.connect();
      try {
        await drop.query(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
      } finally {
        await drop.end();
      }
    },
  };
}
