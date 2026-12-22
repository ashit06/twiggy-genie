import { randomIds, systemClock, type Clock, type IdGenerator, type Services } from '@twiggy/contracts';
import type { DbHandle } from '@twiggy/db';
import { createFakeServices } from '@twiggy/fakes';
import type { AppConfig } from './config';

// Wiring. Phase 0 uses the in-memory fakes for every service. Phase 2 (the
// integrator) replaces each fake with the real service from @twiggy/domain,
// built on `db`, and sets SERVICES=real as the default.

export interface Container extends Services {
  config: AppConfig;
  db: DbHandle;
  clock: Clock;
  ids: IdGenerator;
  mode: 'fake' | 'real';
}

export function createContainer(opts: { config: AppConfig; db: DbHandle; clock?: Clock; ids?: IdGenerator }): Container {
  const clock = opts.clock ?? systemClock;
  const ids = opts.ids ?? randomIds;
  if (opts.config.services === 'real') {
    throw new Error('SERVICES=real: the real domain services are wired in Phase 2. Use the default (fake) for now.');
  }
  const fakes = createFakeServices({ clock, ids, stageSeconds: opts.config.stageSeconds });
  return {
    config: opts.config,
    db: opts.db,
    clock,
    ids,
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
