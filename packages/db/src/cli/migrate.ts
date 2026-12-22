import { createDb, dbConfigFromEnv } from '../client';

const handle = await createDb(dbConfigFromEnv());
try {
  await handle.migrate();
  console.log('Migrations applied.');
} finally {
  await handle.close();
}
