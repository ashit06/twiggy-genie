import { createDb, type DbHandle } from '../client';
import { seedCatalog } from '../seed';

/**
 * Fresh in-memory PGlite database with migrations applied, optionally seeded.
 * One per test file; nothing is shared. Cannot prove row locking: use
 * createPgTestDb for that.
 */
export async function createTestDb(opts: { seed?: boolean } = {}): Promise<DbHandle> {
  const handle = await createDb({ kind: 'pglite' });
  await handle.migrate();
  if (opts.seed) await seedCatalog(handle.db, { skipCsvCheck: true });
  return handle;
}
