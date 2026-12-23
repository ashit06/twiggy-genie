import { FakeClock, SequentialIds, unwrap, type Diet, type IdGenerator } from '@twiggy/contracts';
import type { Database } from '@twiggy/db';
import { TEST_SCRYPT_PARAMS, createAuthService } from '../../auth';
import { createCartService } from '../../cart';
import { createCatalogService, loadCatalogData } from '../../catalog';
import { createGuardrailService } from '../../guardrails';
import { createOrderEventBus, createOrderService } from '../../orders';
import { createProfileService } from '../../profile';
import { createGroupSafety } from '../safety';
import { createGroupService } from '../service';

// The real domain services wired the way the server container wires them,
// on one database (PGlite or real Postgres). Users are created through the
// real sign-up, so they have emails, profiles and non-eval rows.

export const T0 = '2026-06-01T07:00:00.000Z';

/** Chaat Hub 1 (R001, Bengaluru, open). */
export const DOSA = 'D0001'; // veg, no allergens, 343
export const LEMON_RICE = 'D0010'; // veg, peanut, 228
export const CHICKEN = 'D0002'; // nonveg, no allergens, 286
/** Another Bengaluru restaurant (R085). */
export const OTHER_DOSA = 'D2101';

export async function makeStack(db: Database, opts: { ids?: IdGenerator; clock?: FakeClock } = {}) {
  const clock = opts.clock ?? new FakeClock(T0);
  const ids = opts.ids ?? new SequentialIds();
  const guardrails = createGuardrailService();
  const auth = createAuthService({ db, clock, ids, scrypt: TEST_SCRYPT_PARAMS });
  const profile = createProfileService({ db, clock });
  const safety = createGroupSafety({ db, profiles: profile });
  const guarded = safety.profileService(profile);
  const catalog = createCatalogService({ data: await loadCatalogData(db), guardrails, profile: guarded });
  const cart = createCartService({ db, catalog, guardrails, profile: guarded, clock, ids });
  const bus = createOrderEventBus();
  const orders = createOrderService({ db, clock, ids, profiles: guarded, catalog, guardrails, bus, group: safety });
  const groups = createGroupService({ db, clock, ids, catalog, cart, guardrails, safety });
  let n = 0;
  async function user(diet: Diet | string, allergens: string[] = [], email?: string): Promise<string> {
    const r = await auth.signup({
      email: email ?? `member${++n}.${Math.random().toString(36).slice(2, 8)}@example.test`,
      password: 'password-123',
      diet,
      allergens,
      city: 'Bengaluru',
    });
    return unwrap(r).user.id;
  }
  /** Host with a cart from R001 and an open group; returns the join code. */
  async function hostWithGroup(diet: Diet = 'veg', allergens: string[] = [], dishes: [string, number][] = [[DOSA, 1]]) {
    const host = await user(diet, allergens);
    for (const [dish_id, quantity] of dishes) unwrap(await cart.add(host, { dish_id, quantity, replace_cart: false }));
    const link = unwrap(await groups.create(host));
    return { host, code: link.code, link };
  }
  return { db, clock, ids, guardrails, auth, profile, safety, catalog, cart, orders, groups, user, hostWithGroup };
}

export type Stack = Awaited<ReturnType<typeof makeStack>>;
