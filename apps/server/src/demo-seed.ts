import { and, count, eq } from 'drizzle-orm';
import { FakeClock, parseToolInput, randomIds, systemClock, type Clock, type Dish, type IdGenerator } from '@twiggy/contracts';
import { orders as ordersTable, users, type DbHandle } from '@twiggy/db';
import {
  createAuthService,
  createCartService,
  createCatalogService,
  createGuardrailService,
  createOrderEventBus,
  createOrderService,
  createProfileService,
  type CatalogData,
  type ScryptParams,
} from '@twiggy/domain';

// Optional demo account (LLD 2): created only when DEMO_EMAIL and
// DEMO_PASSWORD are both set, with a few past delivered orders so "my usual"
// works in a live demo. Safe to run on every boot: an existing account is
// never changed (its password is not reset), and history is added only while
// the account has no orders at all.
//
// Everything goes through the real services: sign-up hashes the password with
// the auth module's hasher, and the past orders are added, previewed and placed with a
// clock set in the past, so the guardrails check every dish and the rows have
// the same shape as live orders.

export interface DemoSeedEnv {
  DEMO_EMAIL?: string;
  DEMO_PASSWORD?: string;
}

export type DemoSeedResult =
  | { status: 'skipped'; reason: string }
  | { status: 'created' | 'existing'; userId: string; ordersAdded: number };

export const DEMO_PROFILE = { diet: 'veg', allergens: ['peanut'], city: 'Bengaluru' } as const;

/** Days ago for each past order; the first set appears twice, so it is "the usual". */
const HISTORY: { daysAgo: number; set: 'usual' | 'other' }[] = [
  { daysAgo: 9, set: 'usual' },
  { daysAgo: 5, set: 'other' },
  { daysAgo: 2, set: 'usual' },
];

export async function seedDemoAccount(opts: {
  db: DbHandle;
  catalogData: CatalogData;
  env?: DemoSeedEnv;
  clock?: Clock;
  ids?: IdGenerator;
  scrypt?: ScryptParams;
}): Promise<DemoSeedResult> {
  const env = opts.env ?? process.env;
  const email = env.DEMO_EMAIL?.trim();
  const password = env.DEMO_PASSWORD;
  if (!email || !password) return { status: 'skipped', reason: 'DEMO_EMAIL and DEMO_PASSWORD are not both set' };

  const now = (opts.clock ?? systemClock).now();
  const ids = opts.ids ?? randomIds;
  const db = opts.db.db;
  const past = new FakeClock(now);
  const guardrails = createGuardrailService();
  const profile = createProfileService({ db, clock: past });
  const auth = createAuthService({ db, clock: past, ids, scrypt: opts.scrypt });
  const catalog = createCatalogService({ data: opts.catalogData, guardrails, profile });
  const cart = createCartService({ db, catalog, guardrails, profile, clock: past, ids });
  const orders = createOrderService({ db, clock: past, ids, profiles: profile, catalog, guardrails, bus: createOrderEventBus() });

  const firstOrder = new Date(now.getTime() - (HISTORY[0]!.daysAgo + 1) * 86_400_000);
  past.set(firstOrder);
  let userId: string;
  let status: 'created' | 'existing';
  const signup = await auth.signup({ email, password, ...DEMO_PROFILE, allergens: [...DEMO_PROFILE.allergens] });
  if (signup.ok) {
    userId = signup.value.user.id;
    status = 'created';
  } else if (signup.error.code === 'EMAIL_TAKEN') {
    const [row] = await db.select({ id: users.id }).from(users).where(eq(users.email, email.toLowerCase())).limit(1);
    if (!row) throw new Error('demo seed: email taken but no user row found');
    userId = row.id;
    status = 'existing';
  } else {
    throw new Error(`demo seed: sign-up failed with ${signup.error.code}`);
  }

  const [{ n }] = (await db.select({ n: count() }).from(ordersTable).where(and(eq(ordersTable.userId, userId)))) as [{ n: number }];
  if (Number(n) > 0) return { status, userId, ordersAdded: 0 };

  const p = await profile.get(userId);
  if (!p.ok) throw new Error(`demo seed: profile missing (${p.error.code})`);
  const sets = pickDishSets(opts.catalogData, (dish) => {
    const r = catalog.getRestaurant(dish.restaurant_id);
    return !!r && r.city === p.value.address.city && guardrails.assertDishAllowed(dish, r, p.value, []).ok;
  });

  let added = 0;
  for (const h of HISTORY) {
    past.set(new Date(now.getTime() - h.daysAgo * 86_400_000));
    await cart.clear(userId);
    for (const dish of sets[h.set]) {
      const input = parseToolInput('add_to_cart', { dish_id: dish.id, quantity: 1 });
      if (!input.success) throw new Error('demo seed: bad add_to_cart input');
      const r = await cart.add(userId, input.data);
      if (!r.ok) throw new Error(`demo seed: add ${dish.id} failed with ${r.error.code}`);
    }
    const preview = await orders.preview(userId);
    if (!preview.ok) throw new Error(`demo seed: preview failed with ${preview.error.code}`);
    const placed = await orders.place(userId, { confirmation_id: preview.value.confirmation_id, confirm_high_value: false });
    if (!placed.ok) throw new Error(`demo seed: place failed with ${placed.error.code}`);
    added++;
  }
  return { status, userId, ordersAdded: added };
}

/** Two dishes from the first open restaurant (by id) with three safe dishes; "other" is its third dish. */
function pickDishSets(data: CatalogData, safe: (dish: Dish) => boolean): { usual: Dish[]; other: Dish[] } {
  const restaurants = [...data.restaurants].filter((r) => r.is_open).sort((a, b) => a.id.localeCompare(b.id));
  for (const r of restaurants) {
    const dishes = data.dishes
      .filter((d) => d.restaurant_id === r.id && safe(d) && d.price <= 600)
      .sort((a, b) => a.id.localeCompare(b.id));
    const distinct: Dish[] = [];
    for (const d of dishes) if (!distinct.some((x) => x.name === d.name)) distinct.push(d);
    if (distinct.length >= 3) return { usual: distinct.slice(0, 2), other: distinct.slice(2, 3) };
  }
  throw new Error('demo seed: no open restaurant has three safe dishes for the demo profile');
}
