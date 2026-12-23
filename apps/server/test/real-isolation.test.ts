import { afterAll, beforeAll, describe, it } from 'vitest';
import { runTwoUserIsolation } from './isolation-scenario';
import { startRealServer, type RealServer } from './real-harness';

// SERVICES=real on PGlite. The same scenario runs on real Postgres in
// real-isolation.pg.test.ts, where the two users' requests truly overlap.

let s: RealServer;
beforeAll(async () => {
  s = await startRealServer();
});
afterAll(async () => {
  await s?.close();
});

describe('two users in parallel (PGlite)', () => {
  it("never see each other's cart, orders or confirmations", async () => {
    await runTwoUserIsolation(s);
  });
});
