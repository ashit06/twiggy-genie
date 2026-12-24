import { eq } from 'drizzle-orm';
import {
  FakeClock,
  unwrap,
  type IdGenerator,
  type OrderStatusEvent,
  type StageSeconds,
} from '@twiggy/contracts';
import { cartItems, carts, users, type Database } from '@twiggy/db';
import { createFakeServices, type FakeServices } from '@twiggy/fakes';
import { createOrderEventBus, type InProcessOrderEventBus } from '../event-bus';
import { createOrderService, type OrderCatalog, type OrderProfileSource } from '../service';
import { createOrderTicker, type OrderTicker } from '../ticker';

// Test wiring: the real order service and ticker on a real database (PGlite
// or Postgres), with the in-memory fakes standing in for the profile,
// catalogue and guardrail services that other lanes own. Cart rows are
// written straight into the tables, as the catalogue module's cart service would.

export const STAGES: StageSeconds = { PLACED: 45, ACCEPTED: 45, PREPARING: 60, OUT_FOR_DELIVERY: 60 };
export const T0 = '2026-01-01T12:00:00.000Z';

export interface Ctx {
  db: Database;
  clock: FakeClock;
  fakes: FakeServices;
  bus: InProcessOrderEventBus;
  service: ReturnType<typeof createOrderService>;
  ticker: OrderTicker;
  /** A user with a profile in the fakes and a users row in the database. */
  user(input: { diet: string; allergens?: string[]; city?: string; budget?: number | null }): Promise<string>;
  /** Replace the user's cart with these lines, bumping the version. */
  setCart(userId: string, lines: ReadonlyArray<readonly [string, number]>): Promise<void>;
  /** Every bus event for this user, in order. */
  record(userId: string): OrderStatusEvent[];
}

export function makeCtx(
  db: Database,
  ids: IdGenerator,
  opts: {
    profiles?: (fakes: FakeServices) => OrderProfileSource;
    catalog?: (fakes: FakeServices) => OrderCatalog;
    profileAttempts?: number;
  } = {},
): Ctx {
  const clock = new FakeClock(T0);
  const fakes = createFakeServices({ clock, ids, stageSeconds: STAGES });
  const bus = createOrderEventBus();
  const service = createOrderService({
    db,
    clock,
    ids,
    profiles: opts.profiles?.(fakes) ?? fakes.profile,
    catalog: opts.catalog?.(fakes) ?? fakes.catalog,
    guardrails: fakes.guardrails,
    bus,
    stageSeconds: STAGES,
    profileAttempts: opts.profileAttempts,
  });
  const ticker = createOrderTicker({ db, clock, ids, bus });
  return {
    db,
    clock,
    fakes,
    bus,
    service,
    ticker,
    async user(input) {
      const { userId } = await fakes.createUser({ ...input, kind: 'eval' });
      await db.insert(users).values({ id: userId, isEval: true });
      return userId;
    },
    async setCart(userId, lines) {
      await writeCart(db, fakes, userId, lines);
    },
    record(userId) {
      const seen: OrderStatusEvent[] = [];
      bus.subscribe(userId, (e) => seen.push(e));
      return seen;
    },
  };
}

export async function writeCart(
  db: Database,
  fakes: Pick<FakeServices, 'catalog'>,
  userId: string,
  lines: ReadonlyArray<readonly [string, number]>,
): Promise<void> {
  const restaurantId = lines.length ? unwrapDish(fakes, lines[0]![0]).restaurant_id : null;
  await db.transaction(async (tx) => {
    const [cart] = await tx.select().from(carts).where(eq(carts.userId, userId)).for('update');
    const cartId = cart?.id ?? `crt_${userId}`;
    if (cart) {
      await tx.update(carts).set({ restaurantId, version: cart.version + 1 }).where(eq(carts.id, cartId));
    } else {
      await tx.insert(carts).values({ id: cartId, userId, restaurantId, version: 1 });
    }
    await tx.delete(cartItems).where(eq(cartItems.cartId, cartId));
    if (lines.length) await tx.insert(cartItems).values(lines.map(([dishId, quantity]) => ({ cartId, dishId, quantity })));
  });
}

function unwrapDish(fakes: Pick<FakeServices, 'catalog'>, id: string) {
  const d = fakes.catalog.getDish(id);
  if (!d) throw new Error(`no dish ${id}`);
  return d;
}

export { unwrap };
