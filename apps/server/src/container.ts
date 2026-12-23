import { randomIds, systemClock, type Clock, type IdGenerator, type Services } from '@twiggy/contracts';
import type { DbHandle } from '@twiggy/db';
import {
  createAuthService,
  createCartService,
  createCatalogService,
  createGuardrailService,
  createOrderEventBus,
  createOrderService,
  createOrderTicker,
  createProfileService,
  loadCatalogData,
  type CatalogData,
  type ScryptParams,
} from '@twiggy/domain';
import { createFakeServices } from '@twiggy/fakes';
import type { AppConfig } from './config';

// Wiring. SERVICES=real (the default) builds the domain services on `db`;
// SERVICES=fake keeps the in-memory fakes for tests and fast UI work.
//
// The real catalogue lives in memory and is read from the database once, so
// real mode needs it loaded before the container exists: call
// `buildContainer` (async, loads it), or pass `catalogData` yourself.
// Every service receives the same guardrails, profile, catalogue and cart
// instances, so all of them apply one set of rules to one view of the user.

export interface Container extends Services {
  config: AppConfig;
  db: DbHandle;
  clock: Clock;
  ids: IdGenerator;
  mode: 'fake' | 'real';
}

export interface ContainerOptions {
  config: AppConfig;
  db: DbHandle;
  clock?: Clock;
  ids?: IdGenerator;
  /** Real mode only: the seeded catalogue, from loadCatalogData(db). */
  catalogData?: CatalogData;
  /** Real mode only: scrypt cost for password hashing (tests pass TEST_SCRYPT_PARAMS). */
  scrypt?: ScryptParams;
  /** Real mode only: order ticker period. Default 1000 ms (LLD 6). */
  tickerIntervalMs?: number;
}

export function createContainer(opts: ContainerOptions): Container {
  const clock = opts.clock ?? systemClock;
  const ids = opts.ids ?? randomIds;
  const base = { config: opts.config, db: opts.db, clock, ids };

  if (opts.config.services === 'real') {
    if (!opts.catalogData) {
      throw new Error('SERVICES=real needs the catalogue loaded from the database first: use buildContainer(), or pass catalogData.');
    }
    const db = opts.db.db;
    const guardrails = createGuardrailService();
    const auth = createAuthService({ db, clock, ids, scrypt: opts.scrypt });
    const profile = createProfileService({ db, clock });
    const catalog = createCatalogService({ data: opts.catalogData, guardrails, profile });
    const cart = createCartService({ db, catalog, guardrails, profile, clock, ids });
    const orderEvents = createOrderEventBus();
    const orders = createOrderService({
      db,
      clock,
      ids,
      profiles: profile,
      catalog,
      guardrails,
      bus: orderEvents,
      stageSeconds: opts.config.stageSeconds,
    });
    const ticker = createOrderTicker({ db, clock, ids, bus: orderEvents, intervalMs: opts.tickerIntervalMs });
    return { ...base, mode: 'real', auth, profile, guardrails, catalog, cart, orders, orderEvents, tasks: [ticker] };
  }

  const fakes = createFakeServices({ clock, ids, stageSeconds: opts.config.stageSeconds });
  return {
    ...base,
    mode: 'fake',
    auth: fakes.auth,
    profile: fakes.profile,
    guardrails: fakes.guardrails,
    catalog: fakes.catalog,
    cart: fakes.cart,
    orders: fakes.orders,
    orderEvents: fakes.orderEvents,
    tasks: fakes.tasks,
  };
}

/** createContainer, loading the catalogue from the database first in real mode. */
export async function buildContainer(opts: Omit<ContainerOptions, 'catalogData'>): Promise<Container> {
  if (opts.config.services !== 'real') return createContainer(opts);
  const catalogData = await loadCatalogData(opts.db.db);
  return createContainer({ ...opts, catalogData });
}
