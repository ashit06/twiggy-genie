import { createDb, dbConfigFromEnv } from '../client';
import { catalogCounts, seedCatalog } from '../seed';

const handle = await createDb(dbConfigFromEnv());
try {
  await seedCatalog(handle.db);
  console.log('Seeded.', await catalogCounts(handle.db));
} finally {
  await handle.close();
}
