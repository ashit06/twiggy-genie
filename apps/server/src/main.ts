import { serve } from '@hono/node-server';
import { createDb, seedCatalog } from '@twiggy/db';
import { createApp } from './app';
import { loadConfig } from './config';
import { createContainer } from './container';

// Entry point. `npm start` needs DATABASE_URL (migrate and seed beforehand with
// db:migrate and db:seed). `--local` (npm run start:local) runs on PGlite,
// migrated and seeded at boot, with no database server.

const config = loadConfig();
const db = config.local
  ? await createDb({ kind: 'pglite', dataDir: config.pgliteDir ?? undefined })
  : await createDb({ kind: 'pg', url: config.databaseUrl! });

if (config.local) {
  await db.migrate();
  await seedCatalog(db.db);
}

const container = createContainer({ config, db });
const app = createApp(container);
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  const mode = config.local ? 'local PGlite' : 'Postgres';
  console.log(`Twiggy Genie listening on http://localhost:${info.port} (${mode}, ${container.mode} services, pid ${process.pid})`);
});
for (const task of container.tasks) task.start();

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received, shutting down`);
  for (const task of container.tasks) await task.stop();
  server.close();
  await db.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
