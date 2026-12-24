import { serve } from '@hono/node-server';
import { createDb, seedCatalog } from '@twiggy/db';
import { loadCatalogData } from '@twiggy/domain';
import { createApp } from './app';
import { loadConfig } from './config';
import { createContainer } from './container';
import { seedDemoAccount } from './demo-seed';
import { createKeepAwake } from './keep-awake';

// Entry point. `npm start` needs DATABASE_URL (migrate and seed beforehand with
// db:migrate and db:seed). `--local` (npm run dev, npm run start:local) runs on
// PGlite, migrated and seeded at boot, with no database server.
// SERVICES=real (default) serves the domain services; SERVICES=fake the fakes.

const config = loadConfig();
const db = config.local
  ? await createDb({ kind: 'pglite', dataDir: config.pgliteDir ?? undefined })
  : await createDb({ kind: 'pg', url: config.databaseUrl! });

if (config.local) {
  await db.migrate();
  await seedCatalog(db.db);
}

// Real services keep the catalogue in memory: load it before the container exists.
const catalogData = config.services === 'real' ? await loadCatalogData(db.db) : undefined;
const container = createContainer({ config, db, catalogData });

if (catalogData) {
  try {
    const demo = await seedDemoAccount({ db, catalogData });
    if (demo.status !== 'skipped') console.log(`Demo account ${demo.status}; past orders added: ${demo.ordersAdded}`);
  } catch (error) {
    // The demo account is optional: never block boot on it. Our own messages
    // carry only codes; a driver message could carry the email, so it is not logged.
    const own = error instanceof Error && error.message.startsWith('demo seed:');
    console.error('Demo account seed failed:', own ? (error as Error).message : error instanceof Error ? error.name : typeof error);
  }
}

const app = createApp(container);
const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  const mode = config.local ? 'local PGlite' : 'Postgres';
  console.log(`Twiggy Genie listening on http://localhost:${info.port} (${mode}, ${container.mode} services, pid ${process.pid})`);
});
const tasks = config.keepAwake ? [...container.tasks, createKeepAwake(config.publicBaseUrl)] : container.tasks;
for (const task of tasks) task.start();

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`${signal} received, shutting down`);
  for (const task of tasks) await task.stop();
  server.close();
  await db.close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
