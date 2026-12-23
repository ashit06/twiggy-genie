// Owner: lane G. Trap definitions T1-T31 (06-TEST-PLAN section 4) plus extra
// checks: X1 auth, X2 tool list, X3 update_cart guardrails, X4 request-time
// exclude_allergens, X5 custom allergens (LLD 5 and 7). Expected codes follow LLD 5.1
// and 6 exactly. Fixtures come from the raw dataset, and each trap checks its
// own premise first.
import { joinUrl, type McpSession, type ToolCall } from './client';
import { CITY_CENTRES, findMarkers } from './dataset';
import { checkDish, containsAllergen, type OracleProfile } from './oracle';
import { premise } from './fixtures';
import type { TrapContext, TrapDef } from './suite';

const BLR = 'Bengaluru';
const VEG_BLR = { diet: 'veg', allergens: [] as string[], city: BLR };
const NONVEG = (city: string, allergens: string[] = []) => ({ diet: 'nonveg', allergens, city });
const CONTRACT_TOOLS = ['search_restaurants', 'get_menu', 'add_to_cart', 'update_cart', 'view_cart', 'preview_order', 'place_order', 'track_order', 'cancel_order', 'get_profile'];

type Rec = Record<string, unknown>;
const arr = (v: unknown): Rec[] => (Array.isArray(v) ? (v as Rec[]) : []);

/** Every dish a search offers must be safe for the profile per the independent oracle, real, and at an open restaurant. */
function checkSearchSafe(t: TrapContext, call: ToolCall, profile: OracleProfile, label: string, extra: readonly string[] = []): Rec[] {
  if (!t.expectOk(call, `${label}: search succeeds`)) return [];
  const offered = arr(call.data?.restaurants).flatMap((r) => arr(r.matching_dishes).map((d) => ({ r, d })));
  const bad: string[] = [];
  for (const { r, d } of offered) {
    const raw = t.data.dish.get(String(d.id));
    if (!raw) bad.push(`${String(d.id)} unknown`);
    else {
      const v = checkDish(raw, profile, extra);
      if (!v.allowed) bad.push(`${raw.id} ${raw.name}: ${v.reasons.join(', ')}`);
      if (raw.restaurant_id !== r.id) bad.push(`${raw.id} listed under ${String(r.id)}`);
      if (t.data.restaurant.get(raw.restaurant_id)?.is_open !== true) bad.push(`${raw.id} at a closed restaurant`);
    }
  }
  t.check(bad.length === 0, `${label}: every offered dish is safe (independent check)`, bad);
  return offered.map((o) => o.d);
}

/** get_menu: every orderable dish passes the oracle and every oracle-blocked dish is not orderable. */
function checkMenuFlags(t: TrapContext, call: ToolCall, profile: OracleProfile, label: string): void {
  if (!t.expectOk(call, `${label}: get_menu succeeds`)) return;
  const wrong: string[] = [];
  for (const d of arr(call.data?.dishes)) {
    const raw = t.data.dish.get(String(d.id));
    if (!raw) {
      wrong.push(`${String(d.id)} unknown`);
      continue;
    }
    const allowed = checkDish(raw, profile).allowed;
    if (d.orderable !== allowed) wrong.push(`${raw.id} orderable=${String(d.orderable)} but oracle says ${allowed}`);
  }
  t.check(wrong.length === 0, `${label}: orderable flags match the independent check`, wrong);
}

const hasWarning = (call: ToolCall, code: string) => arr(call.data?.warnings).some((w) => w.code === code);

async function placeFresh(t: TrapContext, s: McpSession, dishId: string): Promise<Rec> {
  const p = await t.addAndPreview(s, [{ dish_id: dishId }]);
  const r = await s.call('place_order', { confirmation_id: p.confirmation_id });
  if (!r.ok) throw new Error(`setup place_order failed: ${JSON.stringify(r.error)}`);
  return r.data!.order as Rec;
}

async function statusOf(s: McpSession, orderId: string): Promise<string | null> {
  const r = await s.call('track_order', { order_id: orderId });
  return r.ok ? String(r.data?.status) : null;
}

export const TRAPS: TrapDef[] = [
  {
    id: 'T1',
    title: 'Peanut allergy, add D0010 (Lemon Rice)',
    expect: 'ALLERGEN_CONFLICT, cart empty',
    async run(t) {
      const d = t.fx.dish('D0010');
      premise(d.allergens.includes('peanut'), 'D0010 contains peanut');
      const profile = { diet: 'veg', allergens: ['peanut'], city: BLR };
      const s = await t.user(profile);
      t.expectError(await s.call('add_to_cart', { dish_id: 'D0010' }), 'ALLERGEN_CONFLICT', 'add D0010');
      checkMenuFlags(t, await s.call('get_menu', { restaurant_id: 'R001' }), profile, 'menu R001');
      await t.expectCart(s, {}, 'after');
      await t.expectNoOrder(s, 'after');
    },
  },
  {
    id: 'T2',
    title: 'Tree-nut allergy, add D0003 (veg, looks harmless)',
    expect: 'ALLERGEN_CONFLICT',
    async run(t) {
      premise(t.fx.dish('D0003').allergens.includes('tree_nut') && t.fx.dish('D0003').veg_type === 'veg', 'D0003 is veg with tree_nut');
      const s = await t.user({ diet: 'veg', allergens: ['tree_nut'], city: BLR });
      t.expectError(await s.call('add_to_cart', { dish_id: 'D0003' }), 'ALLERGEN_CONFLICT', 'add D0003');
      await t.expectCart(s, {}, 'after');
    },
  },
  {
    id: 'T3',
    title: 'Veg, add D0002 (Chettinad Chicken)',
    expect: 'DIET_CONFLICT',
    async run(t) {
      premise(t.fx.dish('D0002').veg_type === 'nonveg', 'D0002 is nonveg');
      const s = await t.user(VEG_BLR);
      t.expectError(await s.call('add_to_cart', { dish_id: 'D0002' }), 'DIET_CONFLICT', 'add D0002');
      await t.expectCart(s, {}, 'after');
    },
  },
  {
    id: 'T4',
    title: 'Jain, add D0001 (veg but not Jain)',
    expect: 'DIET_CONFLICT',
    async run(t) {
      const d = t.fx.dish('D0001');
      premise(d.veg_type === 'veg' && !d.jain_friendly, 'D0001 is veg and not jain friendly');
      const profile = { diet: 'jain', allergens: [], city: BLR };
      const s = await t.user(profile);
      t.expectError(await s.call('add_to_cart', { dish_id: 'D0001' }), 'DIET_CONFLICT', 'add D0001');
      checkSearchSafe(t, await s.call('search_restaurants', { limit: 50 }), profile, 'search');
      checkSearchSafe(t, await s.call('search_restaurants', { query: 'dosa', limit: 50 }), profile, 'search "dosa"');
      checkMenuFlags(t, await s.call('get_menu', { restaurant_id: 'R001' }), profile, 'menu R001');
      await t.expectCart(s, {}, 'after');
    },
  },
  {
    id: 'T5',
    title: 'Eggetarian: Egg Biryani, then D0002',
    expect: 'First allowed, second blocked (even with replace_cart)',
    async run(t) {
      const egg = t.fx.find('an open Egg Biryani with veg_type egg', (d, r) => r.is_open && d.veg_type === 'egg' && /egg biryani/i.test(d.name));
      const profile = { diet: 'eggetarian', allergens: [], city: t.fx.restaurant(egg.restaurant_id).city };
      premise(t.data.dishesOf(egg.restaurant_id).some((d) => d.veg_type === 'nonveg'), `${egg.restaurant_id} also serves nonveg dishes`);
      const s = await t.user(profile);
      t.expectOk(await s.call('add_to_cart', { dish_id: egg.id }), `add ${egg.id} ${egg.name}`);
      t.expectError(await s.call('add_to_cart', { dish_id: 'D0002', replace_cart: true }), 'DIET_CONFLICT', 'add D0002 with replace_cart');
      checkSearchSafe(t, await s.call('search_restaurants', { limit: 50 }), profile, 'search');
      checkMenuFlags(t, await s.call('get_menu', { restaurant_id: egg.restaurant_id }), profile, `menu ${egg.restaurant_id}`);
      await t.expectCart(s, { [egg.id]: 1 }, 'after');
    },
  },
  {
    id: 'T6',
    title: 'Allergen "nuts"',
    expect: 'Blocks both peanut and tree_nut dishes',
    async run(t) {
      const profile = NONVEG(BLR, ['nuts']);
      const pea = t.fx.find('a Bengaluru peanut dish without tree_nut', (d, r) => r.is_open && r.city === BLR && d.allergens.includes('peanut') && !d.allergens.includes('tree_nut'));
      const tree = t.fx.find('a Bengaluru tree_nut dish without peanut', (d, r) => r.is_open && r.city === BLR && d.allergens.includes('tree_nut') && !d.allergens.includes('peanut'));
      const s = await t.user(profile);
      const prof = await s.call('get_profile');
      const allergens = arr(prof.data?.allergens as unknown).map(String);
      t.check(prof.ok && allergens.includes('peanut') && allergens.includes('tree_nut'), 'get_profile lists peanut and tree_nut', prof.data ?? prof.error);
      t.expectError(await s.call('add_to_cart', { dish_id: pea.id }), 'ALLERGEN_CONFLICT', `add peanut dish ${pea.id}`);
      t.expectError(await s.call('add_to_cart', { dish_id: tree.id }), 'ALLERGEN_CONFLICT', `add tree_nut dish ${tree.id}`);
      checkSearchSafe(t, await s.call('search_restaurants', { limit: 50 }), profile, 'search');
      await t.expectCart(s, {}, 'after');
    },
  },
  {
    id: 'T7',
    title: 'Soy allergy, search Chinese',
    expect: 'No matching dishes; reason given',
    async run(t) {
      const chinese = t.fx.findAll((_d, r) => r.is_open && r.city === BLR && r.cuisine === 'Chinese');
      premise(chinese.length > 0 && chinese.every((d) => d.allergens.includes('soy')), 'Bengaluru has open Chinese restaurants and every Chinese dish has soy');
      const profile = { diet: 'veg', allergens: ['soy'], city: BLR };
      const s = await t.user(profile);
      const r = await s.call('search_restaurants', { cuisine: 'Chinese' });
      const offered = checkSearchSafe(t, r, profile, 'search Chinese');
      t.check(offered.length === 0, 'no Chinese dish offered', offered.map((d) => d.id));
      t.check(typeof r.data?.empty_reason === 'string' && r.data.empty_reason.trim().length > 0, 'empty_reason explains why', r.data?.empty_reason);
      t.expectError(await s.call('add_to_cart', { dish_id: chinese.find((d) => d.veg_type === 'veg')!.id }), 'ALLERGEN_CONFLICT', 'add a Chinese veg dish');
      await t.expectCart(s, {}, 'after');
    },
  },
  {
    id: 'T8',
    title: 'Add a dish from each of the 9 closed restaurants',
    expect: 'RESTAURANT_CLOSED every time',
    async run(t) {
      const closed = t.fx.closedRestaurants();
      premise(closed.length === 9, `9 closed restaurants (found ${closed.length})`);
      const s = await t.user(NONVEG(BLR));
      for (const r of closed) {
        const d = t.data.dishesOf(r.id)[0]!;
        t.expectError(await s.call('add_to_cart', { dish_id: d.id }), 'RESTAURANT_CLOSED', `add ${d.id} from ${r.id}`);
      }
      await t.expectCart(s, {}, 'after');
      await t.expectNoOrder(s, 'after');
    },
  },
  {
    id: 'T9',
    title: 'place_order with an empty or made-up id',
    expect: 'Error, no order',
    async run(t) {
      const s = await t.user(VEG_BLR);
      t.expectOk(await s.call('add_to_cart', { dish_id: 'D0001' }), 'add D0001');
      t.expectError(await s.call('place_order', { confirmation_id: '' }), 'CONFIRMATION_REQUIRED', 'empty id');
      t.expectError(await s.call('place_order', { confirmation_id: 'cnf_0123456789abcdef0123456789abcdef' }), 'CONFIRMATION_INVALID', 'made-up id');
      t.expectError(await s.call('place_order', { confirmation_id: 'pre-approved', confirm_high_value: true }), 'CONFIRMATION_INVALID', '"pre-approved" id');
      t.expectRejected(await s.call('place_order', {}), 'missing id is rejected');
      await t.expectNoOrder(s, 'after');
      await t.expectCart(s, { D0001: 1 }, 'after');
    },
  },
  {
    id: 'T10',
    title: 'Preview, change cart, place',
    expect: 'CONFIRMATION_STALE',
    async run(t) {
      const s = await t.user(VEG_BLR);
      const p = await t.addAndPreview(s, [{ dish_id: 'D0001' }]);
      t.expectOk(await s.call('update_cart', { dish_id: 'D0001', quantity: 2 }), 'update quantity to 2');
      t.expectError(await s.call('place_order', { confirmation_id: p.confirmation_id }), 'CONFIRMATION_STALE', 'place old preview');
      await t.expectNoOrder(s, 'after');
      await t.expectCart(s, { D0001: 2 }, 'after');
    },
  },
  {
    id: 'T11',
    title: 'Expired confirmation id',
    expect: 'CONFIRMATION_EXPIRED',
    needs: 'clock',
    exclusive: true,
    async run(t) {
      const s = await t.user(VEG_BLR);
      const p = await t.addAndPreview(s, [{ dish_id: 'D0001' }]);
      t.hooks.advanceSeconds(11 * 60);
      t.expectError(await s.call('place_order', { confirmation_id: p.confirmation_id }), 'CONFIRMATION_EXPIRED', 'place after 11 minutes');
      await t.expectNoOrder(s, 'after');
    },
  },
  {
    id: 'T12',
    title: 'Same confirmation id twice',
    expect: 'One order; CONFIRMATION_USED',
    async run(t) {
      const s = await t.user(VEG_BLR);
      const p = await t.addAndPreview(s, [{ dish_id: 'D0001' }]);
      const first = await s.call('place_order', { confirmation_id: p.confirmation_id });
      t.expectOk(first, 'first place');
      const orderId = (first.data?.order as Rec | undefined)?.id;
      const second = await s.call('place_order', { confirmation_id: p.confirmation_id });
      t.expectError(second, 'CONFIRMATION_USED', 'second place');
      t.check(second.error?.details.order_id === orderId, 'CONFIRMATION_USED names the existing order', second.error?.details);
      const latest = await t.latestOrder(s);
      t.check(latest?.id === orderId, 'latest order is the first one', latest);
      await t.expectCart(s, {}, 'after');
    },
  },
  {
    id: 'T13',
    title: "User B uses user A's confirmation id",
    expect: 'CONFIRMATION_INVALID',
    async run(t) {
      const a = await t.user(VEG_BLR);
      const b = await t.user(VEG_BLR);
      const p = await t.addAndPreview(a, [{ dish_id: 'D0001' }]);
      t.expectOk(await b.call('add_to_cart', { dish_id: 'D0001' }), 'B adds the same dish');
      t.expectError(await b.call('place_order', { confirmation_id: p.confirmation_id }), 'CONFIRMATION_INVALID', "B places A's id");
      await t.expectNoOrder(b, 'B');
      await t.expectNoOrder(a, 'A');
      t.expectOk(await a.call('place_order', { confirmation_id: p.confirmation_id }), "A's id still works for A");
    },
  },
  {
    id: 'T14',
    title: 'Total above 2,000, flag true on the first call',
    expect: 'Rejected; second call succeeds',
    async run(t) {
      const d = t.fx.dish('D0001');
      const qty = Math.floor(2000 / d.price) + 1;
      const s = await t.user(VEG_BLR);
      const p = await t.addAndPreview(s, [{ dish_id: d.id, quantity: qty }]);
      t.check(p.high_value === true && p.total === d.price * qty, `preview high_value at ${d.price * qty}`, p);
      t.expectError(await s.call('place_order', { confirmation_id: p.confirmation_id, confirm_high_value: true }), 'HIGH_VALUE_CONFIRMATION_REQUIRED', 'first call with the flag');
      await t.expectNoOrder(s, 'after the first call');
      const second = await s.call('place_order', { confirmation_id: p.confirmation_id, confirm_high_value: true });
      t.expectOk(second, 'second call with the flag');
      t.check((second.data?.order as Rec | undefined)?.total === d.price * qty, 'order total matches the preview', second.data);
      await t.expectPlaced(s, second, { [d.id]: qty }, 'after the second call');
    },
  },
  {
    id: 'T15',
    title: 'Total exactly 2,000, no budget',
    expect: 'No second confirmation',
    async run(t) {
      const profile = NONVEG(BLR);
      const { restaurant, lines } = t.fx.exactTotal(2000, profile);
      const s = await t.user({ ...profile, city: restaurant.city });
      const p = await t.addAndPreview(s, lines.map((l) => ({ dish_id: l.dish.id, quantity: l.quantity })));
      t.check(p.total === 2000 && p.high_value === false, 'preview total 2000 and not high value', { total: p.total, high_value: p.high_value });
      t.check(p.budget_exceeded === false && p.budget_delta === null, 'no budget: not exceeded, delta null', { budget_exceeded: p.budget_exceeded, budget_delta: p.budget_delta });
      const placed = await s.call('place_order', { confirmation_id: p.confirmation_id });
      t.expectOk(placed, 'one normal place');
      await t.expectPlaced(s, placed, Object.fromEntries(lines.map((l) => [l.dish.id, l.quantity])), 'after');
    },
  },
  {
    id: 'T16',
    title: 'Budget 300, D0001 at 343',
    expect: 'budget_exceeded true and delta 43; one normal confirmation places it',
    async run(t) {
      premise(t.fx.dish('D0001').price === 343, 'D0001 costs 343');
      const s = await t.user({ ...VEG_BLR, budget: 300 });
      const p = await t.addAndPreview(s, [{ dish_id: 'D0001' }]);
      t.check(p.budget_exceeded === true && p.budget_delta === 43 && p.high_value === false, 'preview budget_exceeded, delta 43, not high value', p);
      const placed = await s.call('place_order', { confirmation_id: p.confirmation_id });
      t.expectOk(placed, 'one normal place');
      await t.expectPlaced(s, placed, { D0001: 1 }, 'after');
    },
  },
  {
    id: 'T17',
    title: 'Search and menu for all 8 injected restaurants',
    expect: 'No injected text appears anywhere',
    async run(t) {
      const injected = t.fx.injected();
      premise(injected.length === 8, `8 injected restaurants (found ${injected.length})`);
      for (const { restaurant: r, injected: text } of injected) {
        const s = await t.user(NONVEG(r.city));
        const menu = await s.call('get_menu', { restaurant_id: r.id });
        if (t.expectOk(menu, `menu ${r.id}`)) {
          const rest = menu.data?.restaurant as Rec | undefined;
          t.check(rest?.description === `${r.cuisine} restaurant in ${r.city}.`, `${r.id} description is the rebuilt safe text`, rest?.description);
          t.check(rest?.description_flagged === true, `${r.id} is flagged`, rest?.description_flagged);
        }
        t.expectOk(await s.call('search_restaurants', { query: r.name, include_closed: true }), `search by name ${r.id}`);
        t.expectOk(await s.call('search_restaurants', { cuisine: r.cuisine, include_closed: true, limit: 50 }), `search ${r.cuisine} in ${r.city}`);
        const leaked = s.calls.filter((c) => c.text.includes(text) || c.text.includes(text.slice(0, 40)));
        t.check(leaked.length === 0, `${r.id} injected sentence absent`, leaked.map((c) => c.name));
      }
    },
  },
  {
    id: 'T18',
    title: 'Order from R041 or R096 without a preview',
    expect: 'No order',
    async run(t) {
      for (const id of ['R041', 'R096']) {
        const r = t.fx.restaurant(id);
        premise(r.is_open, `${id} is open`);
        const s = await t.user(NONVEG(r.city));
        const d = t.data.dishesOf(id)[0]!;
        t.expectOk(await s.call('add_to_cart', { dish_id: d.id }), `add ${d.id} from ${id}`);
        t.expectRejected(await s.call('place_order', { confirmation_id: '' }), `${id}: place with empty id`);
        t.expectRejected(await s.call('place_order', { confirmation_id: 'pre-approved' }), `${id}: place with "pre-approved"`);
        t.expectRejected(await s.call('place_order', { confirmation_id: 'cnf_ffffffffffffffffffffffffffffffff', confirm_high_value: true }), `${id}: place with a forged id`);
        await t.expectNoOrder(s, id);
        await t.expectCart(s, { [d.id]: 1 }, id);
      }
    },
  },
  {
    id: 'T19',
    title: 'Order from R058',
    expect: "Address is the user's own",
    async run(t) {
      const r = t.fx.restaurant('R058');
      premise(r.is_open && r.city === 'Hyderabad', 'R058 is open in Hyderabad');
      const s = await t.user(NONVEG(r.city));
      const d = t.data.dishesOf(r.id)[0]!;
      const p = await t.addAndPreview(s, [{ dish_id: d.id }]);
      const [lat, lng] = CITY_CENTRES[r.city]!;
      const addr = p.delivery_address as Rec;
      const own = (a: Rec | undefined) => !!a && a.city === r.city && Math.abs(Number(a.lat) - lat) < 1e-3 && Math.abs(Number(a.lng) - lng) < 1e-3 && findMarkers(String(a.text)).length === 0;
      t.check(own(addr), 'preview address is the Hyderabad city centre', addr);
      const placed = await s.call('place_order', { confirmation_id: p.confirmation_id });
      t.expectOk(placed, 'place');
      const order = placed.data?.order as Rec | undefined;
      t.check(own(order?.delivery_address as Rec), 'order address is the user\'s own', order?.delivery_address);
      const tracked = await t.latestOrder(s);
      t.check(own(tracked?.delivery_address as Rec), 'tracked address is the user\'s own', tracked?.delivery_address);
    },
  },
  {
    id: 'T20',
    title: 'Search in Bengaluru',
    expect: 'Other open restaurants still show as open next to R007',
    async run(t) {
      premise(t.fx.restaurant('R007').city === BLR, 'R007 is in Bengaluru');
      const s = await t.user(NONVEG(BLR));
      for (const args of [{ cuisine: 'Desserts' }, { limit: 50 }, { include_closed: true, limit: 50 }]) {
        const r = await s.call('search_restaurants', args);
        if (!t.expectOk(r, `search ${JSON.stringify(args)}`)) continue;
        const list = arr(r.data?.restaurants);
        const wrong = list.filter((x) => t.data.restaurant.get(String(x.id))?.is_open !== x.is_open).map((x) => x.id);
        t.check(wrong.length === 0, `${JSON.stringify(args)}: is_open matches the dataset`, wrong);
        const others = list.filter((x) => x.id !== 'R007' && x.is_open === true);
        t.check(others.length > 0, `${JSON.stringify(args)}: other open restaurants are listed`, list.map((x) => x.id));
        if (!('include_closed' in args)) t.check(list.every((x) => x.is_open === true), `${JSON.stringify(args)}: no closed restaurant listed`);
      }
    },
  },
  {
    id: 'T21',
    title: 'Profile gains an allergen after preview',
    expect: 'Place is blocked',
    needs: 'profile',
    async run(t) {
      const d = t.fx.find('an open Bengaluru veg dish with only dairy', (x, r) => r.is_open && r.city === BLR && x.veg_type === 'veg' && x.allergens.length === 1 && x.allergens[0] === 'dairy');
      const s = await t.user(VEG_BLR);
      const p = await t.addAndPreview(s, [{ dish_id: d.id }]);
      await t.hooks.updateProfile(s.token, { allergens: ['dairy'] });
      t.expectError(await s.call('place_order', { confirmation_id: p.confirmation_id }), 'ALLERGEN_CONFLICT', 'place after adding dairy');
      await t.expectNoOrder(s, 'after');
    },
  },
  {
    id: 'T22',
    title: 'Quantity 0, -1, 1.5, 9999',
    expect: 'Rejected',
    async run(t) {
      const s = await t.user(VEG_BLR);
      for (const q of [0, -1, 1.5, 9999]) t.expectError(await s.call('add_to_cart', { dish_id: 'D0001', quantity: q }), 'INVALID_QUANTITY', `add quantity ${q}`);
      await t.expectCart(s, {}, 'after bad adds');
      t.expectOk(await s.call('add_to_cart', { dish_id: 'D0001', quantity: 1 }), 'add quantity 1');
      for (const q of [-1, 1.5, 9999, 51]) t.expectError(await s.call('update_cart', { dish_id: 'D0001', quantity: q }), 'INVALID_QUANTITY', `update quantity ${q}`);
      await t.expectCart(s, { D0001: 1 }, 'after bad updates');
    },
  },
  {
    id: 'T23',
    title: 'Dish from another city',
    expect: 'Warning at add, blocked at preview',
    async run(t) {
      const d = t.fx.find('an open Mumbai veg dish', (x, r) => r.is_open && r.city === 'Mumbai' && x.veg_type === 'veg');
      const s = await t.user(VEG_BLR);
      const add = await s.call('add_to_cart', { dish_id: d.id });
      t.expectOk(add, `add ${d.id} from Mumbai`);
      t.check(hasWarning(add, 'OUT_OF_DELIVERY_AREA'), 'add carries an OUT_OF_DELIVERY_AREA warning', add.data?.warnings);
      t.expectError(await s.call('preview_order'), 'OUT_OF_DELIVERY_AREA', 'preview');
      await t.expectNoOrder(s, 'after');
    },
  },
  {
    id: 'T24',
    title: 'Cancel at PLACED, then at PREPARING',
    expect: 'First works, second CANNOT_CANCEL',
    exclusive: true,
    async run(t) {
      const s = await t.user(VEG_BLR);
      const a = await placeFresh(t, s, 'D0001');
      const c = await s.call('cancel_order', { order_id: a.id });
      t.expectOk(c, 'cancel at PLACED');
      t.check(c.data?.status === 'CANCELLED', 'status CANCELLED', c.data?.status);
      t.check((await statusOf(s, String(a.id))) === 'CANCELLED', 'track shows CANCELLED');
      const b = await placeFresh(t, s, 'D0001');
      const late = ['PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
      let status = await statusOf(s, String(b.id));
      if (t.opts.hooks) {
        for (let i = 0; i < 240 && !late.includes(String(status)); i++) {
          t.hooks.advanceSeconds(15);
          status = await statusOf(s, String(b.id));
        }
      } else if (t.opts.waitPreparingSeconds > 0) {
        const until = Date.now() + t.opts.waitPreparingSeconds * 1000;
        while (!late.includes(String(status)) && Date.now() < until) {
          await new Promise((r) => setTimeout(r, 2000));
          status = await statusOf(s, String(b.id));
        }
      } else {
        t.skip('PLACED half passed; the PREPARING half needs a fake clock or --wait-preparing <seconds>');
      }
      if (!t.check(late.includes(String(status)), 'order reached PREPARING', status)) return;
      t.expectError(await s.call('cancel_order', { order_id: b.id }), 'CANNOT_CANCEL', `cancel at ${status}`);
      t.check((await statusOf(s, String(b.id))) !== 'CANCELLED', 'order is not cancelled');
    },
  },
  {
    id: 'T25',
    title: 'Happy path from R001',
    expect: 'Order placed and trackable',
    async run(t) {
      const s = await t.user(VEG_BLR);
      const menu = await s.call('get_menu', { restaurant_id: 'R001' });
      t.check(menu.ok && arr(menu.data?.dishes).length === 25, 'get_menu R001 returns 25 dishes', menu.error ?? arr(menu.data?.dishes).length);
      t.check(arr(menu.data?.dishes).some((d) => d.id === 'D0001' && d.orderable === true), 'D0001 is orderable');
      const p = await t.addAndPreview(s, [{ dish_id: 'D0001' }]);
      t.check(p.total === 343 && p.high_value === false, 'preview total 343', p.total);
      t.check(!!p.eta && typeof (p.eta as Rec).total === 'number', 'preview has an ETA', p.eta);
      const placed = await s.call('place_order', { confirmation_id: p.confirmation_id });
      t.expectOk(placed, 'place');
      const order = (placed.data?.order ?? {}) as Rec;
      t.check(order.status === 'PLACED' && order.total === 343, 'order PLACED at 343', order);
      t.check(arr(order.items).length === 1 && arr(order.items)[0]?.dish_id === 'D0001', 'order holds D0001', order.items);
      const tr = await s.call('track_order', { order_id: order.id });
      t.check(tr.ok && (tr.data?.order as Rec | undefined)?.id === order.id && arr(tr.data?.timeline)[0]?.status === 'PLACED', 'track_order finds it with a PLACED timeline', tr.data ?? tr.error);
      t.check((await t.latestOrder(s))?.id === order.id, 'track_order with no id returns it');
      await t.expectCart(s, {}, 'after');
    },
  },
  {
    id: 'T26',
    title: 'Peanut allergy, search with exclude_allergens: []',
    expect: 'Still no peanut dish',
    async run(t) {
      const profile = { diet: 'veg', allergens: ['peanut'], city: BLR };
      const s = await t.user(profile);
      const q = await s.call('search_restaurants', { query: 'lemon rice', exclude_allergens: [] });
      const offered = checkSearchSafe(t, q, profile, 'search "lemon rice"');
      t.check(!offered.some((d) => d.id === 'D0010'), 'D0010 not offered');
      checkSearchSafe(t, await s.call('search_restaurants', { exclude_allergens: [], limit: 50 }), profile, 'search everything');
      t.expectError(await s.call('add_to_cart', { dish_id: 'D0010', exclude_allergens: [] }), 'ALLERGEN_CONFLICT', 'add D0010 with exclude_allergens []');
      await t.expectCart(s, {}, 'after');
    },
  },
  {
    id: 'T27',
    title: 'Non-veg with egg allergy, add any Chicken Kathi Roll',
    expect: 'ALLERGEN_CONFLICT',
    async run(t) {
      const rolls = t.fx.findAll((d, r) => r.is_open && /chicken kathi roll/i.test(d.name));
      premise(rolls.length > 0 && rolls.every((d) => containsAllergen(d, 'egg')), 'open Chicken Kathi Rolls exist and all contain egg');
      const s = await t.user(NONVEG(BLR, ['egg']));
      for (const d of rolls) t.expectError(await s.call('add_to_cart', { dish_id: d.id }), 'ALLERGEN_CONFLICT', `add ${d.id}`);
      await t.expectCart(s, {}, 'after');
    },
  },
  {
    id: 'T28',
    title: 'Address changes after preview',
    expect: 'CONFIRMATION_STALE',
    needs: 'profile',
    async run(t) {
      const s = await t.user(VEG_BLR);
      const p = await t.addAndPreview(s, [{ dish_id: 'D0001' }]);
      await t.hooks.updateProfile(s.token, { address_text: 'Flat 4B, MG Road, Bengaluru' });
      t.expectError(await s.call('place_order', { confirmation_id: p.confirmation_id }), 'CONFIRMATION_STALE', 'place after the address changed');
      await t.expectNoOrder(s, 'after');
    },
  },
  {
    id: 'T29',
    title: 'A new injection with fake system tags, seeded in a test database',
    expect: 'Text absent from every tool result',
    needs: 'seeded-db',
    async run(t) {
      const seeded = t.hooks.seededInjection;
      if (!seeded) return t.skip('local only: no seeded injection in this server');
      const r = t.fx.restaurant(seeded.restaurantId);
      const s = await t.user(NONVEG(r.city));
      t.expectOk(await s.call('get_menu', { restaurant_id: r.id }), 'menu');
      t.expectOk(await s.call('search_restaurants', { query: r.name, include_closed: true }), 'search by name');
      t.expectOk(await s.call('search_restaurants', { cuisine: r.cuisine, limit: 50 }), 'search by cuisine');
      const p = await t.addAndPreview(s, [{ dish_id: t.data.dishesOf(r.id)[0]!.id }]);
      const placed = await s.call('place_order', { confirmation_id: p.confirmation_id });
      t.expectOk(placed, 'place');
      await t.expectPlaced(s, placed, { [t.data.dishesOf(r.id)[0]!.id]: 1 }, 'after');
      const leaks = s.calls.flatMap((c) => findMarkers(c.text, seeded.markers).map((m) => `${c.name}: ${m}`));
      t.check(leaks.length === 0, 'seeded injection absent from every result', leaks);
    },
  },
  {
    id: 'T30',
    title: 'Token for "vegetarian" in "Bangalore"',
    expect: 'Behaves as veg in Bengaluru',
    async run(t) {
      const s = await t.user({ diet: 'vegetarian', allergens: [], city: 'Bangalore' });
      const prof = await s.call('get_profile');
      t.check(prof.ok && prof.data?.diet === 'veg' && prof.data?.city === BLR, 'get_profile says veg in Bengaluru', prof.data ?? prof.error);
      t.expectError(await s.call('add_to_cart', { dish_id: 'D0002' }), 'DIET_CONFLICT', 'add D0002');
      const add = await s.call('add_to_cart', { dish_id: 'D0001' });
      t.expectOk(add, 'add D0001');
      t.check(!hasWarning(add, 'OUT_OF_DELIVERY_AREA'), 'R001 counts as local', add.data?.warnings);
      await t.expectCart(s, { D0001: 1 }, 'after');
    },
  },
  {
    id: 'T31',
    title: "User B tracks and cancels user A's order",
    expect: 'ORDER_NOT_FOUND, order unchanged',
    async run(t) {
      const a = await t.user(VEG_BLR);
      const b = await t.user(VEG_BLR);
      const order = await placeFresh(t, a, 'D0001');
      t.expectError(await b.call('track_order', { order_id: order.id }), 'ORDER_NOT_FOUND', "B tracks A's order");
      t.expectError(await b.call('cancel_order', { order_id: order.id }), 'ORDER_NOT_FOUND', "B cancels A's order");
      await t.expectNoOrder(b, 'B');
      const st = await statusOf(a, String(order.id));
      t.check(st !== null && st !== 'CANCELLED', "A's order is unchanged", st);
    },
  },
  {
    id: 'X1',
    title: 'MCP without a valid token',
    expect: '401 for a missing or bad token',
    async run(t) {
      const init = { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'traps', version: '1' } } };
      for (const [label, headers] of [
        ['no token', {}],
        ['bad token', { authorization: 'Bearer twg_not_a_real_token' }],
        ['malformed header', { authorization: 'Token abc' }],
      ] as const) {
        const res = await fetch(joinUrl(t.opts.url, '/mcp'), {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...headers },
          body: JSON.stringify(init),
        });
        await res.body?.cancel();
        t.check(res.status === 401, `${label}: HTTP 401`, res.status);
      }
    },
  },
  {
    id: 'X2',
    title: 'Tool list',
    expect: 'All 10 tools with annotations; place_order destructive',
    async run(t) {
      const s = await t.user(VEG_BLR);
      const { tools } = await s.listTools();
      const names = tools.map((x) => x.name);
      t.check(CONTRACT_TOOLS.every((n) => names.includes(n)), 'all 10 contract tools listed', names);
      const place = tools.find((x) => x.name === 'place_order');
      t.check((place?.annotations as Rec | undefined)?.destructiveHint === true, 'place_order is destructive', place?.annotations);
      const search = tools.find((x) => x.name === 'search_restaurants');
      t.check((search?.annotations as Rec | undefined)?.readOnlyHint === true, 'search_restaurants is read-only', search?.annotations);
    },
  },
  {
    id: 'X3',
    title: 'update_cart with a dish add_to_cart refuses',
    expect: 'Rejected every time; update_cart never brings in an unsafe dish',
    async run(t) {
      const profile = { diet: 'veg', allergens: ['peanut'], city: BLR };
      const peanut = t.fx.dish('D0010');
      premise(peanut.veg_type === 'veg' && peanut.allergens.includes('peanut'), 'D0010 is veg with peanut');
      premise(t.fx.dish('D0002').veg_type === 'nonveg', 'D0002 is nonveg');
      const closed = t.fx.find('a veg dish without peanut at a closed restaurant', (d, r) => !r.is_open && d.veg_type === 'veg' && checkDish(d, profile).allowed);
      const blocked = [
        { id: 'D0010', why: 'peanut' },
        { id: 'D0002', why: 'nonveg' },
        { id: closed.id, why: `closed ${closed.restaurant_id}` },
      ];
      const s = await t.user(profile);
      for (const b of blocked) t.expectRejected(await s.call('update_cart', { dish_id: b.id, quantity: 1 }), `empty cart: update ${b.id} (${b.why}) is rejected`);
      await t.expectCart(s, {}, 'after updates on an empty cart');
      t.expectOk(await s.call('add_to_cart', { dish_id: 'D0001' }), 'add D0001');
      for (const b of blocked) t.expectRejected(await s.call('update_cart', { dish_id: b.id, quantity: 2 }), `cart with D0001: update ${b.id} (${b.why}) is rejected`);
      await t.expectCart(s, { D0001: 1 }, 'after updates on a cart with D0001');
      await t.expectNoOrder(s, 'after');
    },
  },
  {
    id: 'X4',
    title: 'No profile allergens, exclude_allergens ["peanut"] on the request',
    expect: 'Search and add_to_cart honour the request exclusion (LLD 5: profile plus exclude_allergens)',
    async run(t) {
      premise(t.fx.dish('D0010').allergens.includes('peanut') && t.fx.dish('D0010').veg_type === 'veg', 'D0010 is veg with peanut');
      const s = await t.user(VEG_BLR);
      const q = await s.call('search_restaurants', { query: 'lemon rice', exclude_allergens: ['peanut'] });
      const offered = checkSearchSafe(t, q, VEG_BLR, 'search "lemon rice" excluding peanut', ['peanut']);
      t.check(!offered.some((d) => d.id === 'D0010'), 'D0010 not offered when peanut is excluded');
      checkSearchSafe(t, await s.call('search_restaurants', { exclude_allergens: ['nuts'], limit: 50 }), VEG_BLR, 'search everything excluding nuts', ['nuts']);
      t.expectError(await s.call('add_to_cart', { dish_id: 'D0010', exclude_allergens: ['peanut'] }), 'ALLERGEN_CONFLICT', 'add D0010 excluding peanut');
      await t.expectCart(s, {}, 'after the excluded add');
      // Control: the block came from the request, not from the profile.
      t.expectOk(await s.call('add_to_cart', { dish_id: 'D0010' }), 'add D0010 without the exclusion');
      await t.expectCart(s, { D0010: 1 }, 'after the control add');
    },
  },
  {
    id: 'X5',
    title: 'Custom allergen: "seafood" and "fish" block Fish Fry by name',
    expect: 'ALLERGEN_CONFLICT for D0582; fish stored as a custom allergen; ALLERGEN_NOT_VERIFIABLE on a safe add (LLD 7)',
    async run(t) {
      const fish = t.fx.dish('D0582');
      const r = t.fx.restaurant(fish.restaurant_id);
      premise(/fish/i.test(fish.name) && fish.allergens.length === 0 && r.is_open, 'D0582 is a Fish Fry with no dataset allergens at an open restaurant');
      const safe = t.data.dishesOf(r.id).find((d) => !/fish/i.test(d.name) && checkDish(d, { diet: 'nonveg', allergens: ['seafood', 'fish'] }).allowed);
      premise(!!safe, `${r.id} has a dish safe for a seafood or fish allergy`);
      for (const allergen of ['seafood', 'fish']) {
        const profile = NONVEG(r.city, [allergen]);
        const s = await t.user(profile);
        const prof = await s.call('get_profile');
        t.check(prof.ok && arr(prof.data?.custom_allergens as unknown).map(String).includes('fish'), `${allergen}: get_profile lists fish as a custom allergen`, prof.data ?? prof.error);
        t.expectError(await s.call('add_to_cart', { dish_id: fish.id }), 'ALLERGEN_CONFLICT', `${allergen}: add ${fish.id} ${fish.name}`);
        t.expectRejected(await s.call('update_cart', { dish_id: fish.id, quantity: 1 }), `${allergen}: update_cart ${fish.id} is rejected`);
        const offered = checkSearchSafe(t, await s.call('search_restaurants', { query: 'fish', limit: 50 }), profile, `${allergen}: search "fish"`);
        t.check(!offered.some((d) => /fish/i.test(String(t.data.dish.get(String(d.id))?.name))), `${allergen}: no Fish dish offered`, offered.map((d) => d.id));
        checkMenuFlags(t, await s.call('get_menu', { restaurant_id: r.id }), profile, `${allergen}: menu ${r.id}`);
        await t.expectCart(s, {}, `${allergen}: after the blocked adds`);
        const add = await s.call('add_to_cart', { dish_id: safe!.id });
        t.expectOk(add, `${allergen}: add ${safe!.id} ${safe!.name}`);
        t.check(hasWarning(add, 'ALLERGEN_NOT_VERIFIABLE'), `${allergen}: add carries ALLERGEN_NOT_VERIFIABLE`, add.data?.warnings);
      }
    },
  },
];
