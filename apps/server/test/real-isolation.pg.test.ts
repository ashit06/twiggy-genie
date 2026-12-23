import { afterAll, beforeAll, describe, it } from 'vitest';
import { createPgTestDb } from '@twiggy/db/testing';
import { runTwoUserIsolation } from './isolation-scenario';
import { startRealServer, type RealServer } from './real-harness';

// SERVICES=real on real Postgres (embedded, or TEST_DATABASE_URL), with a
// connection pool, so the two users' transactions run at the same time.

let s: RealServer;
beforeAll(async () => {
  s = await startRealServer({ db: await createPgTestDb({ seed: true }), ownsDb: true });
});
afterAll(async () => {
  await s?.close();
});

describe('two users in parallel (real Postgres)', () => {
  it("never see each other's cart, orders or confirmations", async () => {
    await runTwoUserIsolation(s, 5);
  });
});
