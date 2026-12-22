import { defineConfig } from 'vitest/config';

// Real Postgres suite. Uses TEST_DATABASE_URL when set (CI service container),
// otherwise starts one embedded-postgres server on a random free port.
// Each test file creates its own database through createPgTestDb().
export default defineConfig({
  test: {
    include: ['packages/**/*.pg.test.ts', 'apps/**/*.pg.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**'],
    globalSetup: ['packages/db/src/testing/pg-global-setup.ts'],
    maxWorkers: 2,
    testTimeout: 60_000,
    hookTimeout: 120_000,
  },
});
