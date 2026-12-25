import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { FakeClock, randomIds, unwrap, type GroupResponse, type Result } from '@twiggy/contracts';
import { confirmations, groupOrders, users, type DbHandle } from '@twiggy/db';
import { createTestDb } from '@twiggy/db/testing';
import { allocate, hashGroupCode } from './service';
import { CHICKEN, DOSA, LEMON_RICE, OTHER_DOSA, T0, makeStack, type Stack } from './__tests__/stack';

// B4 group orders on PGlite with the real services. Races are proven on real
// Postgres in group.pg.test.ts.

let h: DbHandle;
let s: Stack;

beforeAll(async () => {
  h = await createTestDb({ seed: true });
  s = await makeStack(h.db, { clock: new FakeClock(T0) });
});
afterAll(async () => {
  await h?.close();
});

const code = (r: Result<unknown>) => (r.ok ? 'OK' : r.error.code);
const msg = (r: Result<unknown>) => (r.ok ? '' : r.error.message);
const group = (r: Result<GroupResponse>) => unwrap(r).group!;
const line = (g: GroupResponse['group'], dish: string) => g!.cart.items.find((i) => i.dish_id === dish);

describe('allocate', () => {
  it('gives guests their shares in join order, capped by the line, and the host the rest', () => {
    const order = new Map([
      ['a', 0],
      ['b', 1],
    ]);
    const a = allocate(
      [
        { dishId: 'D1', quantity: 5 },
        { dishId: 'D2', quantity: 1 },
      ],
      [
        { dishId: 'D1', userId: 'b', quantity: 2 },
        { dishId: 'D1', userId: 'a', quantity: 1 },
        { dishId: 'D2', userId: 'a', quantity: 3 },
        { dishId: 'D9', userId: 'a', quantity: 3 },
        { dishId: 'D1', userId: 'gone', quantity: 3 },
      ],
      order,
    );
    expect(a.get('D1')).toEqual({ guests: [{ userId: 'a', quantity: 1 }, { userId: 'b', quantity: 2 }], host: 2 });
    expect(a.get('D2')).toEqual({ guests: [{ userId: 'a', quantity: 1 }], host: 0 });
    expect(a.has('D9')).toBe(false);
  });
});

describe('users without a group see no change', () => {
  it('add, preview and place work as before, with no group stamp', async () => {
    const u = await s.user('veg', ['peanut']);
    expect(unwrap(await s.groups.view(u))).toEqual({ group: null, ended: null, warnings: [] });
    expect(code(await s.cart.add(u, { dish_id: LEMON_RICE, quantity: 1, replace_cart: false }))).toBe('ALLERGEN_CONFLICT');
    expect(msg(await s.cart.add(u, { dish_id: LEMON_RICE, quantity: 1, replace_cart: false }))).toBe(
      'Lemon Rice (Regular) contains peanut, which the user must avoid.',
    );
    unwrap(await s.cart.add(u, { dish_id: DOSA, quantity: 1, replace_cart: false }));
    const p = unwrap(await s.orders.preview(u));
    const [row] = await h.db.select().from(confirmations).where(eq(confirmations.id, p.confirmation_id));
    expect(row!.groupStamp).toBeNull();
    expect(code(await s.orders.place(u, { confirmation_id: p.confirmation_id, confirm_high_value: false }))).toBe('OK');
  });

  it('get_profile and the profile stay the user\'s own while hosting', async () => {
    const { host, code: c } = await s.hostWithGroup('nonveg');
    const guest = await s.user('veg', ['peanut']);
    unwrap(await s.groups.join(guest, { code: c }));
    expect(unwrap(await s.profile.summary(host))).toMatchObject({ diet: 'nonveg', allergens: [] });
    expect(unwrap(await s.profile.get(host))).toMatchObject({ diet: 'nonveg', allergens: [] });
    unwrap(await s.groups.close(host));
  });
});

describe('the host switching restaurants while a group is open', () => {
  it('is refused with or without replace_cart, and works once the group is closed', async () => {
    const { host, code: c } = await s.hostWithGroup();
    const guest = await s.user('veg');
    unwrap(await s.groups.join(guest, { code: c }));
    unwrap(await s.groups.setShare(guest, { dish_id: LEMON_RICE, quantity: 2 }));
    const before = group(await s.groups.view(host)).cart.items;
    for (const replace_cart of [false, true]) {
      expect(code(await s.cart.add(host, { dish_id: OTHER_DOSA, quantity: 1, replace_cart }))).toBe('CART_RESTAURANT_CONFLICT');
    }
    const refused = await s.cart.add(host, { dish_id: OTHER_DOSA, quantity: 1, replace_cart: true });
    expect(!refused.ok && refused.error.next_step).toMatch(/close the group/);
    expect(group(await s.groups.view(host)).cart.items).toEqual(before);
    // An emptied cart does not free the group from its restaurant either.
    for (const i of before) unwrap(await s.cart.update(host, { dish_id: i.dish_id, quantity: 0 }));
    expect(code(await s.cart.add(host, { dish_id: OTHER_DOSA, quantity: 1, replace_cart: true }))).toBe('CART_RESTAURANT_CONFLICT');
    unwrap(await s.groups.close(host));
    expect(code(await s.cart.add(host, { dish_id: OTHER_DOSA, quantity: 1, replace_cart: true }))).toBe('OK');
  });

  it('an expired group does not block the host, nor claim the new dishes', async () => {
    const clock = new FakeClock(T0);
    const r = await makeStack(h.db, { ids: randomIds, clock });
    const { host, code: c } = await r.hostWithGroup();
    const guest = await r.user('veg');
    unwrap(await r.groups.join(guest, { code: c }));
    unwrap(await r.groups.setShare(guest, { dish_id: LEMON_RICE, quantity: 2 }));
    clock.advanceMinutes(25 * 60);
    unwrap(await r.cart.add(host, { dish_id: OTHER_DOSA, quantity: 1, replace_cart: true }));
    unwrap(await r.groups.view(host));
    expect(unwrap(await r.cart.get(host)).cart.items.map((i) => [i.dish_id, i.quantity])).toEqual([[OTHER_DOSA, 1]]);
  });
});

describe('creating a group and its link', () => {
  it('needs a dish in the cart', async () => {
    const u = await s.user('veg');
    expect(code(await s.groups.create(u))).toBe('CART_EMPTY');
  });

  it('refuses eval-token users', async () => {
    const t = unwrap(await s.auth.createEvalToken({ diet: 'veg', allergens: [], city: 'Bengaluru' }));
    unwrap(await s.cart.add(t.userId, { dish_id: DOSA, quantity: 1, replace_cart: false }));
    expect(code(await s.groups.create(t.userId))).toBe('FEATURE_DISABLED');
    const { code: c, host } = await s.hostWithGroup();
    expect(code(await s.groups.join(t.userId, { code: c }))).toBe('NOT_FOUND');
    expect(code(await s.groups.invite(t.userId, c))).toBe('OK'); // reading the invite is harmless; joining is not allowed
    unwrap(await s.groups.close(host));
  });

  it('allows one live group per user', async () => {
    const { host } = await s.hostWithGroup();
    expect(code(await s.groups.create(host))).toBe('VALIDATION_ERROR');
    unwrap(await s.groups.close(host));
    expect(code(await s.groups.create(host))).toBe('OK');
    unwrap(await s.groups.close(host));
  });

  it('stores only a hash of a random code of at least 128 bits', async () => {
    const r = await makeStack(h.db, { ids: randomIds, clock: new FakeClock(T0) });
    const { host, code: c, link } = await r.hostWithGroup();
    expect(c).toMatch(/^[A-Za-z0-9_-]{43}$/); // 256 bits, base64url
    expect(link.path).toBe(`/group/${c}`);
    const [row] = await h.db.select().from(groupOrders).where(eq(groupOrders.hostUserId, host));
    expect(row!.codeHash).toBe(hashGroupCode(c));
    expect(JSON.stringify(row)).not.toContain(c);
    // A new link replaces the old one.
    const again = unwrap(await r.groups.newLink(host));
    const guest = await r.user('veg');
    expect(code(await r.groups.join(guest, { code: c }))).toBe('NOT_FOUND');
    expect(code(await r.groups.join(guest, { code: again.code }))).toBe('OK');
    unwrap(await r.groups.close(host));
  });

  it('a wrong, malformed, closed or expired code is NOT_FOUND', async () => {
    const guest = await s.user('veg');
    for (const bad of ['nope', 'x', '../../etc', 'a'.repeat(300), '\u0000abcd']) {
      expect(code(await s.groups.join(guest, { code: bad }))).toBe('NOT_FOUND');
      expect(code(await s.groups.invite(guest, bad))).toBe('NOT_FOUND');
    }
    const { host, code: c } = await s.hostWithGroup();
    unwrap(await s.groups.close(host));
    expect(code(await s.groups.join(guest, { code: c }))).toBe('NOT_FOUND');

    const clock = new FakeClock(T0);
    const t = await makeStack(h.db, { clock, ids: randomIds });
    const g2 = await t.hostWithGroup();
    clock.advanceMinutes(24 * 60 - 1);
    expect(code(await t.groups.invite(guest, g2.code))).toBe('OK');
    clock.advanceMinutes(1);
    expect(code(await t.groups.invite(guest, g2.code))).toBe('NOT_FOUND');
    expect(code(await t.groups.join(guest, { code: g2.code }))).toBe('NOT_FOUND');
  });
});

describe('joining and privacy', () => {
  it('members see display names and who added what, never emails, addresses or allergen lists', async () => {
    const host = await s.user('nonveg', [], 'meera.iyer@example.test');
    unwrap(await s.cart.add(host, { dish_id: DOSA, quantity: 1, replace_cart: false }));
    const { code: c } = unwrap(await s.groups.create(host));
    const guest = await s.user('veg', ['peanut', 'lemon'], 'arjun.k+food@corp.example');
    const invite = unwrap(await s.groups.invite(guest, c));
    expect(invite).toMatchObject({ host_name: 'Meera', member_count: 1, already_member: false, is_host: false });
    expect(invite.restaurant).toMatchObject({ id: 'R001' });

    const g = group(await s.groups.join(guest, { code: c }));
    expect(g.role).toBe('guest');
    expect(g.members.map((m) => [m.display_name, m.role, m.is_you])).toEqual([
      ['Meera', 'host', false],
      ['Arjun', 'guest', true],
    ]);
    const g2 = group(await s.groups.setShare(guest, { dish_id: DOSA, quantity: 2 }));
    expect(line(g2, DOSA)!.quantity).toBe(3);
    expect(line(g2, DOSA)!.added_by.map((a) => [a.display_name, a.quantity])).toEqual([
      ['Arjun', 2],
      ['Meera', 1],
    ]);
    expect(g2.cart.eta).toBeNull(); // worked out from the host's address: host only

    const hostView = group(await s.groups.view(host));
    expect(hostView.cart.eta).not.toBeNull();
    for (const v of [g2, hostView, invite]) {
      const text = JSON.stringify(v);
      expect(text).not.toMatch(/@|example|Bengaluru city centre|lemon"|"peanut"\]|usr_/);
    }
    // Joining twice is a no-op; display names stay unique.
    expect(group(await s.groups.join(guest, { code: c })).members).toHaveLength(2);
    const twin = await s.user('veg', [], 'arjun.s@example.test');
    expect(group(await s.groups.join(twin, { code: c })).members.map((m) => m.display_name)).toEqual(['Meera', 'Arjun', 'Arjun 2']);
    unwrap(await s.groups.close(host));
  });

  it('a user in one group cannot join another', async () => {
    const a = await s.hostWithGroup();
    const b = await s.hostWithGroup();
    const guest = await s.user('veg');
    unwrap(await s.groups.join(guest, { code: a.code }));
    expect(code(await s.groups.join(guest, { code: b.code }))).toBe('VALIDATION_ERROR');
    expect(code(await s.groups.join(a.host, { code: b.code }))).toBe('VALIDATION_ERROR');
    unwrap(await s.groups.close(a.host));
    unwrap(await s.groups.close(b.host));
  });
});

describe('merged safety at add, preview and place', () => {
  it('blocks a dish for anyone in the group at add, without saying who', async () => {
    const { host, code: c } = await s.hostWithGroup('nonveg');
    const guest = await s.user('veg', ['peanut']);
    unwrap(await s.groups.join(guest, { code: c }));
    const viaHost = await s.cart.add(host, { dish_id: LEMON_RICE, quantity: 1, replace_cart: false });
    expect(code(viaHost)).toBe('ALLERGEN_CONFLICT');
    expect(msg(viaHost)).toBe('Lemon Rice (Regular) contains peanut; a group member is allergic to peanut.');
    expect(code(await s.groups.setShare(guest, { dish_id: LEMON_RICE, quantity: 1 }))).toBe('ALLERGEN_CONFLICT');
    expect(code(await s.groups.setShare(host, { dish_id: CHICKEN, quantity: 1 }))).toBe('DIET_CONFLICT');
    // The host's catalogue view carries the group's needs too.
    const menu = unwrap(await s.groups.menu(guest));
    const lemon = menu.dishes.find((d) => d.id === LEMON_RICE)!;
    expect(lemon.orderable).toBe(false);
    expect(lemon.blocked_reasons).toEqual(['Contains peanut']);
    const search = unwrap(await s.catalog.getMenu(host, { restaurant_id: 'R001' }));
    expect(search.dishes.find((d) => d.id === CHICKEN)!.orderable).toBe(false);
    unwrap(await s.groups.close(host));
    // Closed: the host is back to their own profile.
    expect(code(await s.cart.add(host, { dish_id: LEMON_RICE, quantity: 1, replace_cart: false }))).toBe('OK');
  });

  it('a guest joining with a new allergen blocks an existing line at preview and kills the outstanding confirmation', async () => {
    const { host, code: c } = await s.hostWithGroup('nonveg', [], [[DOSA, 1], [LEMON_RICE, 1]]);
    const before = unwrap(await s.orders.preview(host));
    const guest = await s.user('veg', ['peanut']);
    const g = group(await s.groups.join(guest, { code: c }));
    expect(g.has_blocked_items).toBe(true);
    expect(line(g, LEMON_RICE)!.blocked_reasons).toEqual(['Contains peanut']);

    const p = await s.orders.preview(host);
    expect(code(p)).toBe('ALLERGEN_CONFLICT');
    expect(msg(p)).toBe('Lemon Rice (Regular) contains peanut; a group member is allergic to peanut.');
    const placed = await s.orders.place(host, { confirmation_id: before.confirmation_id, confirm_high_value: false });
    expect(code(placed)).toBe('CONFIRMATION_STALE');
    expect(unwrap(await s.orders.list(host))).toHaveLength(0);

    unwrap(await s.groups.removeLine(host, LEMON_RICE));
    const ok2 = unwrap(await s.orders.preview(host));
    const order = unwrap(await s.orders.place(host, { confirmation_id: ok2.confirmation_id, confirm_high_value: false })).order;
    expect(order.items.map((i) => i.dish_id)).toEqual([DOSA]);
    // The order ends the group for everyone.
    expect(unwrap(await s.groups.view(guest))).toMatchObject({ group: null, ended: { reason: 'placed' } });
    expect(unwrap(await s.groups.view(host))).toMatchObject({ group: null, ended: { reason: 'placed' } });
    expect(code(await s.groups.join(await s.user('veg'), { code: c }))).toBe('NOT_FOUND');
  });

  it('a guest custom allergen counts too (checked by dish name)', async () => {
    const { host, code: c } = await s.hostWithGroup('nonveg', [], [[LEMON_RICE, 1]]);
    const guest = await s.user('nonveg', ['lemon']);
    unwrap(await s.groups.join(guest, { code: c }));
    const p = await s.orders.preview(host);
    expect(code(p)).toBe('ALLERGEN_CONFLICT');
    expect(msg(p)).toContain('a group member is allergic to lemon');
    unwrap(await s.groups.close(host));
  });

  it('the strictest diet applies', async () => {
    const { host, code: c } = await s.hostWithGroup('nonveg', [], [[CHICKEN, 1]]);
    unwrap(await s.groups.join(await s.user('veg'), { code: c }));
    const p = await s.orders.preview(host);
    expect(code(p)).toBe('DIET_CONFLICT');
    expect(msg(p)).toContain("the group's strictest diet is vegetarian");
    unwrap(await s.groups.close(host));
  });

  it('any membership change makes an outstanding preview stale, even when every line is still safe', async () => {
    const { host, code: c } = await s.hostWithGroup('nonveg');
    const p1 = unwrap(await s.orders.preview(host));
    const guest = await s.user('nonveg');
    unwrap(await s.groups.join(guest, { code: c }));
    expect(code(await s.orders.place(host, { confirmation_id: p1.confirmation_id, confirm_high_value: false }))).toBe('CONFIRMATION_STALE');
    const p2 = unwrap(await s.orders.preview(host));
    unwrap(await s.groups.leave(guest));
    expect(code(await s.orders.place(host, { confirmation_id: p2.confirmation_id, confirm_high_value: false }))).toBe('CONFIRMATION_STALE');
    unwrap(await s.groups.close(host));
  });

  it('a guest adding an allergy to their profile blocks the line and stales the preview', async () => {
    const { host, code: c } = await s.hostWithGroup('nonveg', [], [[LEMON_RICE, 1]]);
    const guest = await s.user('nonveg');
    unwrap(await s.groups.join(guest, { code: c }));
    const p1 = unwrap(await s.orders.preview(host));
    s.clock.advanceSeconds(1);
    unwrap(await s.profile.update(guest, { allergens: ['groundnut'] }));
    expect(code(await s.orders.place(host, { confirmation_id: p1.confirmation_id, confirm_high_value: false }))).toBe('CONFIRMATION_STALE');
    expect(code(await s.orders.preview(host))).toBe('ALLERGEN_CONFLICT');
    unwrap(await s.groups.close(host));
  });

  it('opening a group after a preview stales that preview', async () => {
    const host = await s.user('nonveg');
    unwrap(await s.cart.add(host, { dish_id: DOSA, quantity: 1, replace_cart: false }));
    const p = unwrap(await s.orders.preview(host));
    unwrap(await s.groups.create(host));
    expect(code(await s.orders.place(host, { confirmation_id: p.confirmation_id, confirm_high_value: false }))).toBe('CONFIRMATION_STALE');
    unwrap(await s.groups.close(host));
  });

  it('above ₹2000 still needs the second confirmation, and guests add only from the group restaurant', async () => {
    const { host, code: c } = await s.hostWithGroup('veg');
    const guest = await s.user('veg');
    unwrap(await s.groups.join(guest, { code: c }));
    expect(code(await s.groups.setShare(guest, { dish_id: OTHER_DOSA, quantity: 1 }))).toBe('CART_RESTAURANT_CONFLICT');
    unwrap(await s.groups.setShare(guest, { dish_id: DOSA, quantity: 5 }));
    const p = unwrap(await s.orders.preview(host));
    expect(p.total).toBe(6 * 343);
    expect(p.high_value).toBe(true);
    expect(code(await s.orders.place(host, { confirmation_id: p.confirmation_id, confirm_high_value: false }))).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');
    expect(code(await s.orders.place(host, { confirmation_id: p.confirmation_id, confirm_high_value: false }))).toBe('HIGH_VALUE_CONFIRMATION_REQUIRED');
    const done = unwrap(await s.orders.place(host, { confirmation_id: p.confirmation_id, confirm_high_value: true }));
    expect(done.order.total).toBe(2058);
    // Guests can never preview or place: those only act on their own (empty) cart.
    expect(code(await s.orders.preview(guest))).toBe('CART_EMPTY');
  });
});

describe('leave, remove, close and expiry', () => {
  it('leaving takes the guest\'s dishes out and their allergens with them', async () => {
    const { host, code: c } = await s.hostWithGroup('nonveg');
    const guest = await s.user('nonveg', ['peanut']);
    unwrap(await s.groups.join(guest, { code: c }));
    unwrap(await s.groups.setShare(guest, { dish_id: DOSA, quantity: 2 }));
    expect(code(await s.groups.leave(host))).toBe('VALIDATION_ERROR');
    expect(unwrap(await s.groups.leave(guest))).toMatchObject({ group: null, ended: { reason: 'left' } });
    const g = group(await s.groups.view(host));
    expect(g.members).toHaveLength(1);
    expect(line(g, DOSA)!.quantity).toBe(1);
    expect(code(await s.cart.add(host, { dish_id: LEMON_RICE, quantity: 1, replace_cart: false }))).toBe('OK');
    // Leaving is not removal: the guest may come back.
    expect(code(await s.groups.join(guest, { code: c }))).toBe('OK');
    unwrap(await s.groups.close(host));
  });

  it('the host can remove a guest (who cannot rejoin) and any line; guests cannot', async () => {
    const { host, code: c } = await s.hostWithGroup('nonveg');
    const guest = await s.user('nonveg');
    const other = await s.user('nonveg');
    const g = group(await s.groups.join(guest, { code: c }));
    unwrap(await s.groups.join(other, { code: c }));
    unwrap(await s.groups.setShare(guest, { dish_id: DOSA, quantity: 1 }));
    unwrap(await s.groups.setShare(other, { dish_id: DOSA, quantity: 1 }));
    const hostId = g.members.find((m) => m.role === 'host')!.id;
    expect(code(await s.groups.removeMember(guest, hostId))).toBe('VALIDATION_ERROR');
    expect(code(await s.groups.close(guest))).toBe('VALIDATION_ERROR');
    expect(code(await s.groups.removeLine(guest, DOSA))).toBe('VALIDATION_ERROR');
    expect(code(await s.groups.removeMember(host, hostId))).toBe('NOT_FOUND');
    expect(code(await s.groups.removeMember(host, 'gmb_nobody'))).toBe('NOT_FOUND');

    const after = group(await s.groups.removeMember(host, g.you));
    expect(after.members.map((m) => m.role)).toEqual(['host', 'guest']);
    expect(line(after, DOSA)!.quantity).toBe(2);
    expect(unwrap(await s.groups.view(guest))).toMatchObject({ group: null, ended: { reason: 'removed' } });
    expect(code(await s.groups.join(guest, { code: c }))).toBe('NOT_FOUND');
    expect(code(await s.groups.invite(guest, c))).toBe('NOT_FOUND');

    const cleared = group(await s.groups.removeLine(host, DOSA));
    expect(cleared.cart.items).toEqual([]);
    unwrap(await s.groups.close(host));
  });

  it('a guest can lower and remove only their own share', async () => {
    const { host, code: c } = await s.hostWithGroup('nonveg', [], [[DOSA, 2]]);
    const guest = await s.user('nonveg');
    unwrap(await s.groups.join(guest, { code: c }));
    unwrap(await s.groups.setShare(guest, { dish_id: DOSA, quantity: 3 }));
    let g = group(await s.groups.setShare(guest, { dish_id: DOSA, quantity: 1 }));
    expect(line(g, DOSA)!.quantity).toBe(3);
    g = group(await s.groups.setShare(guest, { dish_id: DOSA, quantity: 0 }));
    expect(line(g, DOSA)!.quantity).toBe(2);
    expect(line(g, DOSA)!.added_by).toEqual([expect.objectContaining({ quantity: 2, is_you: false })]);
    expect(code(await s.groups.setShare(guest, { dish_id: DOSA, quantity: 1.5 }))).toBe('INVALID_QUANTITY');
    expect(code(await s.groups.setShare(guest, { dish_id: DOSA, quantity: 51 }))).toBe('INVALID_QUANTITY');
    expect(code(await s.groups.setShare(guest, { dish_id: 'D9999', quantity: 1 }))).toBe('DISH_NOT_FOUND');
    unwrap(await s.groups.close(host));
  });

  it('closing keeps only the host\'s own dishes; expiry does the same at the next touch', async () => {
    const { host, code: c } = await s.hostWithGroup('nonveg');
    const guest = await s.user('nonveg', ['peanut']);
    unwrap(await s.groups.join(guest, { code: c }));
    unwrap(await s.groups.setShare(guest, { dish_id: DOSA, quantity: 2 }));
    expect(unwrap(await s.groups.close(host))).toMatchObject({ group: null, ended: { reason: 'closed' } });
    expect(unwrap(await s.cart.get(host)).cart.items).toEqual([expect.objectContaining({ dish_id: DOSA, quantity: 1 })]);
    expect(unwrap(await s.groups.view(guest))).toMatchObject({ group: null, ended: { reason: 'closed' } });

    const clock = new FakeClock(T0);
    const t = await makeStack(h.db, { clock, ids: randomIds });
    const g2 = await t.hostWithGroup('nonveg');
    const guest2 = await t.user('nonveg', ['peanut']);
    unwrap(await t.groups.join(guest2, { code: g2.code }));
    unwrap(await t.groups.setShare(guest2, { dish_id: DOSA, quantity: 2 }));
    clock.advanceMinutes(24 * 60 + 1);
    // Fail closed: until the group is actually ended, its allergens still apply.
    expect(code(await t.cart.add(g2.host, { dish_id: LEMON_RICE, quantity: 1, replace_cart: false }))).toBe('ALLERGEN_CONFLICT');
    expect(code(await t.groups.setShare(guest2, { dish_id: DOSA, quantity: 3 }))).toBe('NOT_FOUND');
    expect(unwrap(await t.groups.view(guest2))).toMatchObject({ group: null, ended: { reason: 'expired' } });
    expect(unwrap(await t.cart.get(g2.host)).cart.items).toEqual([expect.objectContaining({ dish_id: DOSA, quantity: 1 })]);
    expect(code(await t.cart.add(g2.host, { dish_id: LEMON_RICE, quantity: 1, replace_cart: false }))).toBe('OK');
  });
});

describe('eval users', () => {
  it('have no users row email and never appear in a group', async () => {
    const t = unwrap(await s.auth.createEvalToken({ diet: 'nonveg', allergens: [], city: 'Bengaluru' }));
    const [row] = await h.db.select().from(users).where(eq(users.id, t.userId));
    expect(row!.isEval).toBe(true);
    expect(unwrap(await s.groups.view(t.userId))).toEqual({ group: null, ended: null, warnings: [] });
  });
});
