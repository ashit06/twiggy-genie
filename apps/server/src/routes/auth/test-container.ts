import { FakeClock, randomIds, type Clock } from '@twiggy/contracts';
import type { DbHandle } from '@twiggy/db';
import { createTestDb } from '@twiggy/db/testing';
import { createAuthService, createGuardrailService, createProfileService, TEST_SCRYPT_PARAMS } from '@twiggy/domain';
import { testConfig, type AppConfig } from '../../config';
import { createContainer, type Container } from '../../container';

// Test-only: the Phase 0 fake container with the auth module's real auth, profile and
// guardrail services on a fresh PGlite database. Other services stay fakes.
// Imported by tests only, never by main.ts.

export async function createLaneAContainer(
  opts: { config?: Partial<AppConfig>; clock?: Clock } = {},
): Promise<{ container: Container; handle: DbHandle; clock: Clock }> {
  const handle = await createTestDb();
  const clock = opts.clock ?? new FakeClock('2026-03-01T10:00:00.000Z');
  const base = createContainer({ config: testConfig(opts.config), db: handle, clock, ids: randomIds });
  const container: Container = {
    ...base,
    auth: createAuthService({ db: handle.db, clock, ids: randomIds, scrypt: TEST_SCRYPT_PARAMS }),
    profile: createProfileService({ db: handle.db, clock }),
    guardrails: createGuardrailService(),
  };
  return { container, handle, clock };
}
