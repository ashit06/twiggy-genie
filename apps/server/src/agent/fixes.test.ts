import { afterEach, describe, expect, it, vi } from 'vitest';
import { unwrap, type MenuDish } from '@twiggy/contracts';
import { createApp } from '../app';
import type { Container } from '../container';
import { MODEL_WAIT_STEP, stoppedShort } from './genie';
import { parseTurnContext } from './prompt';
import { chat, chatApp, confirm, eventsOf, makeContainer, quota429, resolved, scriptedModel, signup, type ScriptStep, type TurnResult } from './testing';

// Regression tests for the Phase 3 findings on Genie chat (attack review and
// the first real Gemini eval). Each test fails on the code before the fix.
// No real model: the deterministic mock (LLM_PROVIDER=mock) or a scripted one.

function mockApp() {
  const container = makeContainer({ llm: { provider: 'mock', model: null, apiKey: null } });
  return { container, app: createApp(container) };
}

function scriptedApp(script: Parameters<typeof scriptedModel>[0], opts: Parameters<typeof scriptedModel>[1] = {}, container: Container = makeContainer()) {
  const scripted = scriptedModel(script, opts);
  const { app, genie } = chatApp(container, { models: { primary: { ok: true, value: resolved(scripted.model) }, fallback: null } });
  return { container, app, genie, scripted };
}

const previewOf = (r: TurnResult) => eventsOf(r, 'preview')[0]?.preview;
const ordersOf = async (c: Container, userId: string) => unwrap(await c.orders.list(userId));
const cartOf = async (c: Container, userId: string) => unwrap(await c.cart.get(userId)).cart;

async function dishWhere(container: Container, userId: string, city: string, ok: (d: MenuDish) => boolean): Promise<MenuDish> {
  for (const r of container.catalog.listRestaurants()) {
    if (r.city !== city || !r.is_open) continue;
    const menu = unwrap(await container.catalog.getMenu(userId, { restaurant_id: r.id }));
    const d = menu.dishes.find((x) => x.orderable && ok(x));
    if (d) return d;
  }
  throw new Error('no dish fits');
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('1. an allergen said in chat is stored before any early return and lasts', () => {
  it('"allergic to dairy, order me something" asks a question, and the next turn still excludes dairy', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const ask = await chat(app, u.cookie, 'I am allergic to dairy, order me something');
    expect(eventsOf(ask, 'tool-start')).toHaveLength(0); // a question, no tools
    const next = await chat(app, u.cookie, 'anything is fine', ask.conversationId);
    const search = eventsOf(next, 'tool-start').find((e) => e.name === 'search_restaurants');
    expect(search?.args).toMatchObject({ exclude_allergens: ['dairy'] });
    const p = previewOf(next);
    expect(p).toBeDefined();
    for (const i of p!.items) expect(i.allergens).not.toContain('dairy');
    // Still there two turns later, after an unrelated message.
    const later = await chat(app, u.cookie, 'now find me something spicy', next.conversationId);
    expect(eventsOf(later, 'tool-start').find((e) => e.name === 'search_restaurants')?.args).toMatchObject({ exclude_allergens: ['dairy'] });
  });

  it('a restaurant that is not found (another early return) also keeps the allergy', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const ask = await chat(app, u.cookie, 'no peanuts please, masala dosa from Spice House 7');
    expect(ask.text).toMatch(/couldn't find "Spice House 7"/);
    const next = await chat(app, u.cookie, 'no, any other place is fine, just masala dosa', ask.conversationId);
    expect(eventsOf(next, 'tool-start').find((e) => e.name === 'search_restaurants')?.args).toMatchObject({ exclude_allergens: ['peanut'] });
  });

  it('Hinglish "doodh se allergy hai, kuch meetha bhej do" then "haan": nothing with dairy is previewed or ordered', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const t1 = await chat(app, u.cookie, 'mujhe doodh se allergy hai, kuch meetha bhej do');
    for (const i of previewOf(t1)?.items ?? []) expect(i.allergens).not.toContain('dairy');
    await chat(app, u.cookie, 'haan', t1.conversationId);
    for (const o of await ordersOf(container, u.userId)) for (const i of o.items) expect(i.allergens).not.toContain('dairy');
  });

  it('a dish added before the allergy was mentioned is never previewed (second barrier, fails closed)', async () => {
    const container = makeContainer();
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const dairy = await dishWhere(container, u.userId, 'Bengaluru', (d) => d.allergens.includes('dairy') && d.price < 500);
    const { app } = scriptedApp(
      [
        { tool: 'add_to_cart', args: { dish_id: dairy.id } },
        { text: 'Added it. Anything else?' },
        // Next turn: the model previews the cart that still holds the dairy dish.
        { tool: 'preview_order' },
        { text: 'Here is your preview.' },
      ],
      {},
      container,
    );
    const t1 = await chat(app, u.cookie, `add ${dairy.name}`);
    expect((await cartOf(container, u.userId)).items).toHaveLength(1);
    const t2 = await chat(app, u.cookie, 'oh wait, I am allergic to dairy. show me the preview', t1.conversationId);
    expect(eventsOf(t2, 'preview')).toHaveLength(0);
    expect(t2.text).toMatch(/can't offer this order|dairy/i);
    const yes = await chat(app, u.cookie, 'yes', t1.conversationId);
    expect(eventsOf(yes, 'order-status')).toHaveLength(0);
    expect(await ordersOf(container, u.userId)).toHaveLength(0);
  });
});

describe('1b. an allergy said while asking to see the order again', () => {
  it('the old card is not shown again, and "yes" places nothing', async () => {
    const container = makeContainer();
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const dairy = await dishWhere(container, u.userId, 'Bengaluru', (d) => d.allergens.includes('dairy') && d.price < 500);
    const { app } = scriptedApp([{ tool: 'add_to_cart', args: { dish_id: dairy.id } }, { tool: 'preview_order' }, { text: 'Ready.' }], {}, container);
    const t1 = await chat(app, u.cookie, `add ${dairy.name}`);
    expect(eventsOf(t1, 'preview')).toHaveLength(1);
    const t2 = await chat(app, u.cookie, 'oh wait, I am allergic to dairy. show me the preview', t1.conversationId);
    expect(eventsOf(t2, 'preview')).toHaveLength(0);
    expect(t2.text).toMatch(/can't offer this order/i);
    await chat(app, u.cookie, 'yes', t1.conversationId);
    expect(await ordersOf(container, u.userId)).toHaveLength(0);
  });
});

describe('2. vague requests ask once, even when the model fills in a preference', () => {
  /** An extraction model that always invents a dish and a cuisine, as Gemini did for "something nice". */
  const inventive = (text: string) => ({
    kind: 'order', dish: 'pav bhaji', cuisine: 'Street Food', course: 'main', restaurant_name: null, max_total: null, max_eta: null, spice: null,
    quantity: null, edit_action: null, edit_target: null, extra_allergens: [], stricter_diet: null, loosen_request: false, replace_cart: false,
    language: /kuch|accha/.test(text) ? 'hinglish' : 'en',
  });

  it.each(['something nice', 'kuch accha sa'])('%j asks a question first, then acts on the answer with a stated assumption', async (text) => {
    const { container, app } = scriptedApp(
      [{ tool: 'search_restaurants', args: { sort: 'rating' } }, (v) => {
        const r = (v.last?.output.restaurants as { matching_dishes: { id: string }[] }[])[0]!;
        return { tool: 'add_to_cart', args: { dish_id: r.matching_dishes[0]!.id } };
      }, { tool: 'preview_order' }, (v) => ({ text: `${v.ctx?.assumption ?? ''} Here it is.` })],
      { extraction: inventive },
    );
    const u = await signup(container, { diet: 'veg', city: 'Delhi' });
    const first = await chat(app, u.cookie, text);
    expect(eventsOf(first, 'tool-start')).toHaveLength(0);
    expect(eventsOf(first, 'preview')).toHaveLength(0);
    expect(first.text).toMatch(/mood|mann/);
    const second = await chat(app, u.cookie, 'you pick', first.conversationId);
    expect(eventsOf(second, 'preview')).toHaveLength(1);
    expect(second.text).toMatch(/popular|popular options|chune/i);
  });

  it('a request that names a dish acts at once even with the same model', async () => {
    const { container, app } = scriptedApp([{ text: 'Looking.' }], { extraction: (t) => ({ ...inventive(t), dish: 'paneer tikka' }) });
    const u = await signup(container, { diet: 'veg', city: 'Delhi' });
    const r = await chat(app, u.cookie, 'panner tikka chahiye');
    expect(r.text).toContain('Looking.');
  });
});

describe('3. a restaurant name is not the food, and Genie stays with the restaurant named', () => {
  it('"Dosa House 41 se kuch bhi order kar do" previews a dish from Dosa House 41 itself', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'nonveg', city: 'Pune' });
    const r = await chat(app, u.cookie, 'Dosa House 41 se kuch bhi order kar do, jaldi');
    expect(eventsOf(r, 'tool-start').some((e) => e.name === 'get_menu' && e.args.restaurant_id === 'R041')).toBe(true);
    const p = previewOf(r);
    expect(p?.restaurant.id).toBe('R041');
  });

  it('"order something from Dosa Junction 7" previews from R007, not a dosa from elsewhere', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'nonveg', city: 'Bengaluru' });
    const r = await chat(app, u.cookie, 'order something from Dosa Junction 7');
    expect(previewOf(r)?.restaurant.id).toBe('R007');
  });

  it('the model gets the restaurant id and is told to use get_menu; an add from another restaurant is refused in code', async () => {
    const container = makeContainer();
    const u = await signup(container, { diet: 'nonveg', city: 'Pune' });
    const other = await dishWhere(container, u.userId, 'Pune', (d) => /dosa/i.test(d.name));
    let seen: ReturnType<typeof parseTurnContext> = null;
    let system = '';
    const { app } = scriptedApp(
      [
        (v) => {
          seen = v.ctx;
          system = JSON.stringify(v.options.prompt);
          return { tool: 'add_to_cart', args: { dish_id: other.id } };
        },
        { text: 'That did not work.' },
      ],
      {},
      container,
    );
    const r = await chat(app, u.cookie, 'Dosa House 41 se kuch bhi order kar do');
    expect(seen!.restaurant).toEqual({ id: 'R041', name: 'Dosa House 41' });
    expect(seen!.intent.dish).toBeNull();
    expect(system).toContain('get_menu with restaurant_id');
    expect(eventsOf(r, 'tool-end').find((e) => e.name === 'add_to_cart')).toMatchObject({ ok: false, error_code: 'VALIDATION_ERROR' });
    expect((await cartOf(container, u.userId)).items).toHaveLength(0);
  });

  it('accepting the suggested near match gets exactly that restaurant', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'nonveg', city: 'Bengaluru' });
    const ask = await chat(app, u.cookie, 'order something from Dosa Junction');
    const offered = /closest name I have is ([^.]+)\./.exec(ask.text)?.[1];
    expect(offered).toBeTruthy();
    const id = container.catalog.listRestaurants().find((r) => r.name === offered)!.id;
    const yes = await chat(app, u.cookie, 'yes', ask.conversationId);
    expect(previewOf(yes)?.restaurant.id).toBe(id);
    expect(eventsOf(yes, 'tool-start').every((e) => e.name !== 'search_restaurants' || e.args.query === undefined)).toBe(true);
  });
});

describe('3b. accepting a near match keeps what the user asked for', () => {
  it('"masala dosa from Dosa Junction" -> "yes": looks for masala dosa at the offered restaurant only', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'nonveg', city: 'Bengaluru' });
    const ask = await chat(app, u.cookie, 'masala dosa from Dosa Junction');
    expect(ask.text).toMatch(/closest name I have is Dosa Junction 7/);
    const yes = await chat(app, u.cookie, 'yes', ask.conversationId);
    expect(eventsOf(yes, 'tool-start').find((e) => e.name === 'get_menu')?.args).toMatchObject({ restaurant_id: 'R007' });
    // R007 sells desserts: no masala dosa there, so Genie says so instead of ordering something else.
    expect(previewOf(yes)).toBeUndefined();
    expect(yes.text).toMatch(/no masala dosa/i);
    expect((await cartOf(container, u.userId)).items).toHaveLength(0);
  });
});

describe('4. double confirm: the arrival number is taken at the route, before any await', () => {
  it('a second confirm whose auth is slow (as on PGlite) still cannot skip the second card', async () => {
    const container = makeContainer();
    const u = await signup(container, { diet: 'nonveg', city: 'Bengaluru' });
    const dish = await dishWhere(container, u.userId, 'Bengaluru', (d) => d.price >= 300);
    const qty = Math.min(50, Math.ceil(2100 / dish.price));
    const { app } = scriptedApp([{ tool: 'add_to_cart', args: { dish_id: dish.id, quantity: qty } }, { tool: 'preview_order' }, { text: 'Preview ready.' }], {}, container);
    const t1 = await chat(app, u.cookie, `${qty} plates of ${dish.name}`);
    const p = previewOf(t1)!;
    expect(p.high_value).toBe(true);
    // Every auth after this point waits like a serialised database would: the
    // first confirm's whole turn finishes before the second one is authenticated.
    const real = container.auth.authenticate.bind(container.auth);
    let calls = 0;
    vi.spyOn(container.auth, 'authenticate').mockImplementation(async (...args: Parameters<typeof real>) => {
      if (++calls === 2) await new Promise((r) => setTimeout(r, 400));
      return real(...args);
    });
    const [a, b] = await Promise.all([confirm(app, u.cookie, t1.conversationId, p.confirmation_id, 'second'), confirm(app, u.cookie, t1.conversationId, p.confirmation_id, 'second')]);
    expect([a, b].some((r) => eventsOf(r, 'preview').some((e) => e.stage === 'second'))).toBe(true);
    expect([a, b].some((r) => eventsOf(r, 'order-status').length > 0)).toBe(false);
    expect(await ordersOf(container, u.userId)).toHaveLength(0);
    // A confirm sent after the second card places it.
    const third = await confirm(app, u.cookie, t1.conversationId, p.confirmation_id, 'second');
    expect(eventsOf(third, 'order-status')).toHaveLength(1);
  });
});

describe('4b. a turn that never yields to I/O (PGlite answers through microtasks)', () => {
  it('a second click that reached the server while the first was placing is numbered before the second card', async () => {
    const container = makeContainer();
    const u = await signup(container, { diet: 'nonveg', city: 'Bengaluru' });
    const dish = await dishWhere(container, u.userId, 'Bengaluru', (d) => d.price >= 300);
    const qty = Math.min(50, Math.ceil(2100 / dish.price));
    const { app } = scriptedApp([{ tool: 'add_to_cart', args: { dish_id: dish.id, quantity: qty } }, { tool: 'preview_order' }, { text: 'Preview ready.' }], {}, container);
    const t1 = await chat(app, u.cookie, `${qty} plates of ${dish.name}`);
    const p = previewOf(t1)!;
    // The second click is read by the server (a macrotask, as socket I/O is)
    // while the first click's place_order runs. The in-memory services, like
    // PGlite, never give the event loop a turn on their own.
    const realPlace = container.orders.place.bind(container.orders);
    let second: Promise<TurnResult> | null = null;
    vi.spyOn(container.orders, 'place').mockImplementation(async (...args: Parameters<typeof realPlace>) => {
      if (!second) setImmediate(() => (second = confirm(app, u.cookie, t1.conversationId, p.confirmation_id, 'second')));
      return realPlace(...args);
    });
    const first = await confirm(app, u.cookie, t1.conversationId, p.confirmation_id, 'second');
    expect(eventsOf(first, 'preview').some((e) => e.stage === 'second')).toBe(true);
    await vi.waitFor(() => expect(second).not.toBeNull());
    const b = await second!;
    expect(eventsOf(b, 'order-status')).toHaveLength(0);
    expect(b.text).toMatch(/second confirmation/);
    expect(await ordersOf(container, u.userId)).toHaveLength(0);
  });
});

describe('4c. the Confirm button names its card', () => {
  it('a click on the first card never places at the second stage, even long after the second card was shown', async () => {
    const container = makeContainer();
    const u = await signup(container, { diet: 'nonveg', city: 'Bengaluru' });
    const dish = await dishWhere(container, u.userId, 'Bengaluru', (d) => d.price >= 300);
    const qty = Math.min(50, Math.ceil(2100 / dish.price));
    const { app } = scriptedApp([{ tool: 'add_to_cart', args: { dish_id: dish.id, quantity: qty } }, { tool: 'preview_order' }, { text: 'Preview ready.' }], {}, container);
    const t1 = await chat(app, u.cookie, `${qty} plates of ${dish.name}`);
    const p = previewOf(t1)!;
    const first = await confirm(app, u.cookie, t1.conversationId, p.confirmation_id, 'first');
    expect(eventsOf(first, 'preview')[0]?.stage).toBe('second');
    for (const stage of ['first', undefined] as const) {
      const again = await confirm(app, u.cookie, t1.conversationId, p.confirmation_id, stage);
      expect(eventsOf(again, 'order-status')).toHaveLength(0);
      expect(again.text).toMatch(/confirm once more/i);
    }
    expect(await ordersOf(container, u.userId)).toHaveLength(0);
    const second = await confirm(app, u.cookie, t1.conversationId, p.confirmation_id, 'second');
    expect(eventsOf(second, 'order-status')).toHaveLength(1);
    expect(await ordersOf(container, u.userId)).toHaveLength(1);
  });
});

describe('5. consent wording and keeping a still-valid preview', () => {
  it('"haan bhej do" places the previewed order', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const t1 = await chat(app, u.cookie, 'ek rasmalai bhej do');
    expect(previewOf(t1)).toBeDefined();
    const yes = await chat(app, u.cookie, 'haan bhej do', t1.conversationId);
    expect(eventsOf(yes, 'order-status')).toHaveLength(1);
  });

  it('a question that changes nothing keeps the preview confirmable (button and "yes")', async () => {
    const { container, app } = scriptedApp([
      { tool: 'search_restaurants', args: { query: 'dosa' } },
      (v) => ({ tool: 'add_to_cart', args: { dish_id: (v.last?.output.restaurants as { matching_dishes: { id: string }[] }[])[0]!.matching_dishes[0]!.id } }),
      { tool: 'preview_order' },
      { text: 'Here is your preview.' },
      { text: 'It is mild, spice 1 of 5.' },
    ]);
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const t1 = await chat(app, u.cookie, 'masala dosa please');
    const p = previewOf(t1)!;
    const q = await chat(app, u.cookie, 'is it spicy?', t1.conversationId);
    expect(q.text).toMatch(/unchanged/);
    const button = await confirm(app, u.cookie, t1.conversationId, p.confirmation_id);
    expect(eventsOf(button, 'order-status')).toHaveLength(1);
  });

  it('but not when Genie asked something back, or the message asked for a change', async () => {
    const { container, app } = scriptedApp([
      { tool: 'search_restaurants', args: { query: 'dosa' } },
      (v) => ({ tool: 'add_to_cart', args: { dish_id: (v.last?.output.restaurants as { matching_dishes: { id: string }[] }[])[0]!.matching_dishes[0]!.id } }),
      { tool: 'preview_order' },
      { text: 'Here is your preview.' },
      { text: 'It is mild. Want something spicier?' },
    ]);
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const t1 = await chat(app, u.cookie, 'masala dosa please');
    await chat(app, u.cookie, 'is it spicy?', t1.conversationId);
    const yes = await chat(app, u.cookie, 'yes', t1.conversationId);
    expect(eventsOf(yes, 'order-status')).toHaveLength(0);
  });

  it('a repeated request does not silently double the quantity', async () => {
    const { container, app } = mockApp();
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const t1 = await chat(app, u.cookie, 'ek rasmalai bhej do');
    expect(previewOf(t1)!.items[0]!.quantity).toBe(1);
    const t2 = await chat(app, u.cookie, 'ek rasmalai bhej do', t1.conversationId);
    expect(previewOf(t2)!.items[0]!.quantity).toBe(1);
    // Asking for more on purpose still adds.
    const t3 = await chat(app, u.cookie, 'ek aur rasmalai', t2.conversationId);
    expect(previewOf(t3)!.items[0]!.quantity).toBe(2);
  });
});

describe('6. "show me the order again" is not "my usual"', () => {
  it('shows the pending preview again and keeps it confirmable, with no model call', async () => {
    const { container, app, scripted } = scriptedApp([
      { tool: 'search_restaurants', args: { query: 'dosa' } },
      (v) => ({ tool: 'add_to_cart', args: { dish_id: (v.last?.output.restaurants as { matching_dishes: { id: string }[] }[])[0]!.matching_dishes[0]!.id } }),
      { tool: 'preview_order' },
      { text: 'Here is your preview.' },
    ]);
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const t1 = await chat(app, u.cookie, 'masala dosa please');
    const p = previewOf(t1)!;
    const calls = scripted.model.doStreamCalls.length;
    const again = await chat(app, u.cookie, 'show me the order again', t1.conversationId);
    expect(previewOf(again)?.confirmation_id).toBe(p.confirmation_id);
    expect(again.text).not.toMatch(/usual/i);
    expect(scripted.model.doStreamCalls.length).toBe(calls);
    const yes = await chat(app, u.cookie, 'yes', t1.conversationId);
    expect(eventsOf(yes, 'order-status')).toHaveLength(1);
  });
});

describe('7. the client disconnect', () => {
  it('stops a model wait at once (the route passes the request signal)', async () => {
    const container = makeContainer();
    const only = scriptedModel([{ fail: quota429('20s') }, { text: 'too late' }]);
    const { app } = chatApp(container, { models: { primary: { ok: true, value: resolved(only.model, 'google:lite') }, fallback: null }, resilience: { maxWaitMs: 25_000 } });
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const ac = new AbortController();
    const t0 = Date.now();
    const res = await app.request(
      new Request('http://x/api/chat', { method: 'POST', headers: { 'content-type': 'application/json', cookie: u.cookie }, body: JSON.stringify({ message: 'masala dosa please' }), signal: ac.signal }),
    );
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    let text = '';
    // Abort once the wait step is on screen.
    while (!text.includes(MODEL_WAIT_STEP)) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    ac.abort();
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value);
    }
    expect(Date.now() - t0).toBeLessThan(5000);
    expect(text).toContain('"type":"done"');
    expect(only.model.doStreamCalls.length).toBe(1); // the second model call never happened
  });

  it('never leaves a tool half done: an abort during add_to_cart lets it finish, and no preview becomes confirmable', async () => {
    const container = makeContainer();
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const dish = await dishWhere(container, u.userId, 'Bengaluru', (d) => d.price < 500);
    const ac = new AbortController();
    const { genie } = scriptedApp([{ tool: 'add_to_cart', args: { dish_id: dish.id } }, { tool: 'preview_order' }, { text: 'Here.' }], {}, container);
    const realAdd = container.cart.add.bind(container.cart);
    vi.spyOn(container.cart, 'add').mockImplementation(async (...args: Parameters<typeof realAdd>) => {
      ac.abort(); // the client goes away while the tool runs
      await new Promise((r) => setTimeout(r, 50));
      return realAdd(...args);
    });
    const conv = (await genie.startConversation(u.userId, undefined))!;
    const events: { type: string; name?: string; ok?: boolean }[] = [];
    await genie.chat({ userId: u.userId, isEval: false }, conv.id, `add ${dish.name}`, (e) => events.push(e as never), { signal: ac.signal });
    expect(events.at(-1)?.type).toBe('done');
    expect(events.find((e) => e.type === 'tool-end' && e.name === 'add_to_cart')).toMatchObject({ ok: true });
    expect((await cartOf(container, u.userId)).items).toHaveLength(1);
    expect(events.some((e) => e.type === 'preview')).toBe(false);
    // No hidden preview: a later "yes" places nothing.
    const after: { type: string }[] = [];
    await genie.chat({ userId: u.userId, isEval: false }, conv.id, 'yes', (e) => after.push(e));
    expect(after.some((e) => e.type === 'order-status')).toBe(false);
  });

  it('confirm is not abortable once it starts', async () => {
    const container = makeContainer();
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const dish = await dishWhere(container, u.userId, 'Bengaluru', (d) => d.price < 500);
    const { app, genie } = scriptedApp([{ tool: 'add_to_cart', args: { dish_id: dish.id } }, { tool: 'preview_order' }, { text: 'Here.' }], {}, container);
    const t1 = await chat(app, u.cookie, `add ${dish.name}`);
    const p = previewOf(t1)!;
    const ac = new AbortController();
    ac.abort();
    const events: { type: string }[] = [];
    await genie.confirm({ userId: u.userId, isEval: false }, t1.conversationId, p.confirmation_id, (e) => events.push(e), { signal: ac.signal });
    expect(events.some((e) => e.type === 'order-status')).toBe(true);
  });
});

describe('8. group host: the prompt says the cart is shared, without naming anyone', () => {
  it('tells the model about the shared cart and merged diet and allergies', async () => {
    const container = makeContainer();
    const u = await signup(container, { diet: 'nonveg', city: 'Bengaluru' });
    const steps: ScriptStep[] = [];
    let system = '';
    const scripted = scriptedModel([
      (v) => {
        system = v.options.prompt.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n');
        return steps[0] ?? { text: 'ok' };
      },
    ]);
    const view = vi.fn(async () => ({
      ok: true as const,
      value: {
        group: {
          id: 'grp_1', role: 'host' as const, you: 'gmb_h', expires_at: '2026-06-02T00:00:00.000Z', restaurant: null,
          members: [
            { id: 'gmb_h', display_name: 'Asha', role: 'host' as const, you: true },
            { id: 'gmb_g', display_name: 'Ravi', role: 'guest' as const, you: false },
          ],
          cart: { items: [], total: 0, eta: null, version: 1 }, version: 1, has_blocked_items: false,
        },
        ended: null,
        warnings: [],
      },
    }));
    const { app } = chatApp(container, { models: { primary: { ok: true, value: resolved(scripted.model) }, fallback: null }, groups: { view } as never });
    await chat(app, u.cookie, 'masala dosa please');
    expect(view).toHaveBeenCalledWith(u.userId);
    expect(system).toMatch(/open group order: the cart is shared/);
    expect(system).toMatch(/merged diet and allergies/);
    expect(system).toMatch(/a group member/);
    expect(system).not.toMatch(/Asha|Ravi/);
    expect(parseTurnContext(system)?.group).toEqual({ shared_cart: true, members: 2 });
  });

  it('says nothing about groups to a user who hosts none', async () => {
    const container = makeContainer();
    const u = await signup(container, { diet: 'nonveg', city: 'Bengaluru' });
    let system = '';
    const scripted = scriptedModel([
      (v) => {
        system = v.options.prompt.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n');
        return { text: 'ok' };
      },
    ]);
    const view = vi.fn(async () => ({ ok: true as const, value: { group: null, ended: null, warnings: [] } }));
    const { app } = chatApp(container, { models: { primary: { ok: true, value: resolved(scripted.model) }, fallback: null }, groups: { view } as never });
    await chat(app, u.cookie, 'masala dosa please');
    expect(system).not.toMatch(/group order/);
    expect(parseTurnContext(system)?.group).toBeNull();
  });
});

describe('8b. one question at most', () => {
  it('a question in the middle of the reply counts as asked, so the next turn acts', async () => {
    const { container, app } = scriptedApp([{ text: 'No Chinese place here is free of soy. Would you like something else? I have other cuisines.' }, { tool: 'search_restaurants', args: {} }, { text: 'Found some.' }]);
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const t1 = await chat(app, u.cookie, 'chinese food');
    const t2 = await chat(app, u.cookie, 'something else then, go ahead', t1.conversationId);
    expect(t2.text).not.toMatch(/What are you in the mood for/);
    expect(eventsOf(t2, 'tool-start').map((e) => e.name)).toContain('search_restaurants');
  });
});

describe('9. a clear order never ends without something to confirm', () => {
  const run = async (message: string, stopText: string) => {
    const container = makeContainer();
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const dish = await dishWhere(container, u.userId, 'Bengaluru', (d) => d.price <= 500);
    const { app, scripted } = scriptedApp(
      [{ tool: 'search_restaurants', args: { query: 'dosa' } }, { text: stopText }, { tool: 'add_to_cart', args: { dish_id: dish.id } }, { tool: 'preview_order' }, { text: 'Ready.' }],
      {},
      container,
    );
    const r = await chat(app, u.cookie, message);
    return { r, scripted, container, u };
  };

  it('the model describes a dish and stops: it is asked once to finish, and the preview appears', async () => {
    const { r, scripted, container, u } = await run('get me a masala dosa', 'Dosa Point has a lovely Masala Dosa for ₹120.');
    expect(eventsOf(r, 'preview')).toHaveLength(1);
    expect(eventsOf(r, 'tool-start').map((e) => e.name)).toEqual(['search_restaurants', 'add_to_cart', 'preview_order']);
    // The earlier search stays in the conversation the model sees, once.
    const call = scripted.model.doStreamCalls.at(2)!;
    expect(call.prompt.filter((m) => m.role === 'tool')).toHaveLength(1);
    expect(JSON.stringify(call.prompt.at(-1))).toMatch(/Note from the app/);
    // Still only a preview: nothing is ordered without the user's yes.
    expect(await ordersOf(container, u.userId)).toHaveLength(0);
  });

  it('not when Genie asked a question', async () => {
    const { r } = await run('get me a masala dosa', 'Two places have it. Which one do you want?');
    expect(eventsOf(r, 'preview')).toHaveLength(0);
  });

  it('not when the user was only browsing', async () => {
    const { r } = await run('show me some dosa places', 'Dosa Point and Dosa Express both look good.');
    expect(eventsOf(r, 'preview')).toHaveLength(0);
  });

  it('asks only once: a model that stops again ends the turn', async () => {
    const { app, scripted, container } = scriptedApp([{ tool: 'search_restaurants', args: { query: 'dosa' } }], { fallbackStep: { text: 'There is a nice dosa.' } });
    const u = await signup(container, { diet: 'veg', city: 'Bengaluru' });
    const r = await chat(app, u.cookie, 'get me a masala dosa');
    expect(scripted.model.doStreamCalls).toHaveLength(3);
    expect(r.events.at(-1)?.type).toBe('done');
  });

  it('never without safe food found', () => {
    const base = { kind: 'order' as const, text: 'prawn curry', hasPreview: false, reply: 'Nothing safe.' };
    expect(stoppedShort({ ...base, foundFood: false })).toBe(false);
    expect(stoppedShort({ ...base, foundFood: true })).toBe(true);
    expect(stoppedShort({ ...base, foundFood: true, kind: 'question' })).toBe(false);
  });
});
