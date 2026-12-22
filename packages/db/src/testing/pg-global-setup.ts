import { startEmbeddedPostgres, type EmbeddedPg } from './embedded';

// Vitest globalSetup for `npm run test:pg`. With TEST_DATABASE_URL set (CI
// Postgres 16 service) it does nothing; otherwise it starts one embedded
// Postgres for the whole run and stops it afterwards.
let server: EmbeddedPg | null = null;

export async function setup(): Promise<void> {
  if (process.env.TEST_DATABASE_URL) return;
  server = await startEmbeddedPostgres();
  process.env.TEST_DATABASE_URL = server.url;
  console.log(`[test:pg] embedded Postgres on port ${server.port}`);
}

export async function teardown(): Promise<void> {
  if (server) await server.stop();
}
