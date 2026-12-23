import { defineConfig } from 'vitest/config';

// Fast suite: unit tests and PGlite integration tests. Real-Postgres tests
// (*.pg.test.ts) run only under `npm run test:pg` (vitest.pg.config.ts).
export default defineConfig({
  test: {
    include: ['packages/**/*.test.ts', 'apps/**/*.test.{ts,tsx}', 'evals/**/*.test.ts', 'tests/**/*.test.ts'],
    exclude: ['**/node_modules/**', '**/dist/**', '**/*.pg.test.ts', 'apps/web/e2e/**', 'apps/web/e2e-real/**'],
    maxWorkers: 2,
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
