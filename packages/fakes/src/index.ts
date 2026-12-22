import { parseStageSeconds, randomIds, systemClock, unwrap, type Clock, type IdGenerator, type Services, type StageSeconds } from '@twiggy/contracts';
import type { Dataset } from '@twiggy/db';
import { FakeAuthService } from './auth.fake';
import { FakeCartService } from './cart.fake';
import { FakeCatalogService } from './catalog.fake';
import { FakeGuardrailService } from './guardrails.fake';
import { FakeOrderEventBus, FakeOrderService } from './orders.fake';
import { FakeProfileService } from './profile.fake';
import { FakeStore, type FakeContext } from './store';

// IN-MEMORY FAKES of every service, built on the real dataset. For parallel
// lane work and tests only. They are not the source of safety and do not
// persist anything. Phase 2 replaces them in apps/server/src/container.ts.

export { FakeAuthService, FakeCartService, FakeCatalogService, FakeGuardrailService, FakeOrderEventBus, FakeOrderService, FakeProfileService, FakeStore };
export { fakeStatusAt } from './orders.fake';
export { eta as fakeEta, haversineKm as fakeHaversineKm } from './geo';

export interface FakeServices extends Services {
  auth: FakeAuthService;
  orders: FakeOrderService;
  store: FakeStore;
  /** Test helper: a user with a profile and a bearer token of the given kind. */
  createUser(input: { diet: string; allergens?: string[]; city?: string; budget?: number | null; kind?: 'eval' | 'mcp' | 'session' }): Promise<{ userId: string; token: string }>;
}

export function createFakeServices(opts: { clock?: Clock; ids?: IdGenerator; stageSeconds?: StageSeconds; dataset?: Dataset; store?: FakeStore } = {}): FakeServices {
  const ctx: FakeContext = {
    clock: opts.clock ?? systemClock,
    ids: opts.ids ?? randomIds,
    stageSeconds: opts.stageSeconds ?? parseStageSeconds(process.env.SIM_STAGE_SECONDS),
    store: opts.store ?? new FakeStore(opts.dataset),
  };
  const guardrails = new FakeGuardrailService();
  const auth = new FakeAuthService(ctx, guardrails);
  const profile = new FakeProfileService(ctx, guardrails);
  const catalog = new FakeCatalogService(ctx, guardrails, profile);
  const cart = new FakeCartService(ctx, guardrails, catalog, profile);
  const orderEvents = new FakeOrderEventBus();
  const orders = new FakeOrderService(ctx, guardrails, catalog, cart, profile, orderEvents);
  return {
    auth,
    profile,
    guardrails,
    catalog,
    cart,
    orders,
    orderEvents,
    tasks: [orders.ticker()],
    store: ctx.store,
    async createUser(input) {
      const kind = input.kind ?? 'eval';
      if (kind === 'eval') {
        const r = unwrap(await auth.createEvalToken({ diet: input.diet, allergens: input.allergens, city: input.city, budget: input.budget }));
        return { userId: r.userId, token: r.token };
      }
      const { user } = unwrap(auth.createUser({ isEval: false, diet: input.diet, allergens: input.allergens, city: input.city, budget: input.budget }));
      const token = kind === 'mcp' ? unwrap(await auth.createToken(user.id, { label: 'test' })).token : auth.issueToken(user.id, 'session', null).token;
      return { userId: user.id, token };
    },
  };
}
