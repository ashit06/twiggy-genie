import { createHash } from 'node:crypto';
import { and, asc, desc, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import {
  GROUP_CODE_TTL_HOURS,
  GROUP_MAX_MEMBERS,
  MAX_QUANTITY,
  TOKEN_PREFIX,
  err,
  ok,
  type Clock,
  type GetMenuOutput,
  type GroupEndReason,
  type GroupInviteResponse,
  type GroupItemRequest,
  type GroupLine,
  type GroupLinkResponse,
  type GroupResponse,
  type GroupShare,
  type GroupView,
  type GuardrailService,
  type IdGenerator,
  type JoinGroupRequest,
  type Profile,
  type Result,
  type CatalogService,
} from '@twiggy/contracts';
import { groupCartShares, groupMembers, groupOrders, users, type Database, type DbExecutor, type Transaction } from '@twiggy/db';
import { lockCart, readCart, type CartLine, type RealCartService } from '../cart';
import { cartEta } from '../catalog/geo';
import { loadProfile } from '../profile/repo';
import { cleanDisplayName, displayNameFromEmail, uniqueName } from './names';
import type { GroupRow, GroupSafety } from './safety';

// B4 group orders (LLD 11). A host shares a link; signed-in guests join and
// add their own dishes to the host's cart. Safety is not decided here: every
// cart change goes through the cart service's guarded add/set with the merged
// profile from GroupSafety, and preview/place re-check it under lock.
//
// What ends a membership, and what happens to the dishes:
//  - a guest leaves or is removed: their share of every line is taken out of
//    the cart, and the membership version changes (outstanding previews go stale);
//  - the host closes the group, or its 24 hours run out (applied at the next
//    touch): every guest share is taken out, the cart keeps the host's own dishes;
//  - the order is placed: the group ends with it (orders service hook).
// Until one of those commits, the group's allergens and diet keep applying.

export interface GroupServiceDeps {
  db: Database;
  clock: Clock;
  ids: IdGenerator;
  catalog: Pick<CatalogService, 'getDish' | 'getRestaurant' | 'getMenu' | 'eta'>;
  cart: Pick<RealCartService, 'mutateIn'>;
  guardrails: Pick<GuardrailService, 'blockedReasons'>;
  safety: GroupSafety;
}

export interface GroupService {
  view(userId: string): Promise<Result<GroupResponse>>;
  create(userId: string): Promise<Result<GroupLinkResponse>>;
  newLink(userId: string): Promise<Result<GroupLinkResponse>>;
  invite(userId: string, code: string): Promise<Result<GroupInviteResponse>>;
  join(userId: string, input: JoinGroupRequest): Promise<Result<GroupResponse>>;
  /** Set the caller's own share of a dish; 0 removes it. */
  setShare(userId: string, input: GroupItemRequest): Promise<Result<GroupResponse>>;
  /** Host only: take a whole line out of the cart. */
  removeLine(userId: string, dishId: string): Promise<Result<GroupResponse>>;
  /** Host only. */
  removeMember(userId: string, memberId: string): Promise<Result<GroupResponse>>;
  /** Guests only. */
  leave(userId: string): Promise<Result<GroupResponse>>;
  /** Host only. */
  close(userId: string): Promise<Result<GroupResponse>>;
  /** The group restaurant's menu, checked against the whole group. */
  menu(userId: string): Promise<Result<GetMenuOutput>>;
}

type MemberRow = typeof groupMembers.$inferSelect;
type ShareRow = typeof groupCartShares.$inferSelect;

const CODE_PATTERN = /^[A-Za-z0-9_-]{4,128}$/;

export function hashGroupCode(code: string): string {
  return createHash('sha256').update(`group:${code}`, 'utf8').digest('hex');
}

const notFound = () =>
  err('NOT_FOUND', 'This group link is not valid or has expired.', {
    next_step: 'Ask the host for a new link.',
  });
const notInGroup = () => err('NOT_FOUND', 'You are not in a group order.', { next_step: 'Open a group link from the host.' });
const hostOnly = (what: string) => err('VALIDATION_ERROR', `Only the host can ${what}.`);

/** Postgres unique_violation, also when the driver error is wrapped. */
function isUniqueViolation(error: unknown): boolean {
  for (let e = error, depth = 0; e && typeof e === 'object' && depth < 5; depth++) {
    if ((e as { code?: unknown }).code === '23505') return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

/**
 * Split each cart line between guests (in join order, each capped by what is
 * left of the line) and the host (the rest). Shares for dishes no longer in
 * the cart are dropped. This is how attribution survives the host changing a
 * line through update_cart, which knows nothing about groups.
 */
export function allocate(
  lines: readonly CartLine[],
  shares: readonly Pick<ShareRow, 'dishId' | 'userId' | 'quantity'>[],
  joinOrder: ReadonlyMap<string, number>,
): Map<string, { guests: { userId: string; quantity: number }[]; host: number }> {
  const out = new Map<string, { guests: { userId: string; quantity: number }[]; host: number }>();
  for (const line of lines) {
    const mine = shares
      .filter((s) => s.dishId === line.dishId && joinOrder.has(s.userId))
      .sort((a, b) => joinOrder.get(a.userId)! - joinOrder.get(b.userId)!);
    let left = line.quantity;
    const guests: { userId: string; quantity: number }[] = [];
    for (const s of mine) {
      const q = Math.min(s.quantity, left);
      if (q > 0) guests.push({ userId: s.userId, quantity: q });
      left -= q;
    }
    out.set(line.dishId, { guests, host: left });
  }
  return out;
}

export function createGroupService(deps: GroupServiceDeps): GroupService {
  const { db, clock, ids, catalog, safety } = deps;

  const expired = (g: GroupRow, now = clock.now()) => now.getTime() >= g.expiresAt.getTime();

  async function liveMembership(ex: DbExecutor, userId: string): Promise<{ member: MemberRow; group: GroupRow } | null> {
    const [row] = await ex
      .select({ member: groupMembers, group: groupOrders })
      .from(groupMembers)
      .innerJoin(groupOrders, eq(groupOrders.id, groupMembers.groupId))
      .where(and(eq(groupMembers.userId, userId), isNull(groupMembers.leftAt)))
      .limit(1);
    return row ?? null;
  }

  async function liveMembers(ex: DbExecutor, groupId: string): Promise<MemberRow[]> {
    return ex
      .select()
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, groupId), isNull(groupMembers.leftAt)))
      // Host first, then guests in join order.
      .orderBy(sql`${groupMembers.role} = 'host' DESC`, asc(groupMembers.joinedAt), asc(groupMembers.id));
  }

  const joinOrderOf = (members: readonly MemberRow[]) =>
    new Map(members.filter((m) => m.role === 'guest').map((m, i) => [m.userId, i] as const));

  async function hostProfile(tx: Transaction, hostId: string): Promise<Profile> {
    const p = await loadProfile(tx, hostId);
    if (!p) throw new Error('group host has no profile');
    return p;
  }

  /**
   * Take some guests' shares out of the host's cart. Inside `tx`, with the
   * group row locked for update. Lowering a quantity never needs a guard.
   */
  async function removeShares(tx: Transaction, group: GroupRow, userIds: ReadonlySet<string> | 'all-guests'): Promise<void> {
    const members = await liveMembers(tx, group.id);
    const { lines } = await lockCart(tx, group.hostUserId, ids, clock.now());
    const shares = await tx.select().from(groupCartShares).where(eq(groupCartShares.groupId, group.id));
    const alloc = allocate(lines, shares, joinOrderOf(members));
    const host = await hostProfile(tx, group.hostUserId);
    for (const line of lines) {
      const a = alloc.get(line.dishId);
      if (!a) continue;
      const out = a.guests.filter((g) => userIds === 'all-guests' || userIds.has(g.userId)).reduce((n, g) => n + g.quantity, 0);
      if (out === 0) continue;
      const r = await deps.cart.mutateIn(tx, group.hostUserId, { dish_id: line.dishId, quantity: line.quantity - out, mode: 'set' }, host);
      if (!r.ok) throw new Error(`removing a guest share failed: ${r.error.code}`);
    }
    if (userIds === 'all-guests') {
      await tx.delete(groupCartShares).where(eq(groupCartShares.groupId, group.id));
    } else {
      for (const u of userIds) {
        await tx.delete(groupCartShares).where(and(eq(groupCartShares.groupId, group.id), eq(groupCartShares.userId, u)));
      }
    }
  }

  /** End a group (closed by the host, or expired). `group` must be locked for update and open. */
  async function endGroup(tx: Transaction, group: GroupRow, reason: 'closed' | 'expired'): Promise<void> {
    const now = clock.now();
    await removeShares(tx, group, 'all-guests');
    await tx
      .update(groupMembers)
      .set({ leftAt: now, leftReason: reason })
      .where(and(eq(groupMembers.groupId, group.id), isNull(groupMembers.leftAt)));
    await tx.update(groupOrders).set({ status: 'closed', closedAt: now }).where(eq(groupOrders.id, group.id));
  }

  /** Close the caller's group if its 24 hours are over. Returns the live membership after that, if any. */
  async function touch(userId: string): Promise<{ member: MemberRow; group: GroupRow } | null> {
    const live = await liveMembership(db, userId);
    if (!live || live.group.status !== 'open' || !expired(live.group)) return live;
    await db.transaction(async (tx) => {
      const state = await safety.load(tx, live.group.hostUserId, 'update');
      if (state && state.group.id === live.group.id && expired(state.group)) await endGroup(tx, state.group, 'expired');
    });
    return liveMembership(db, userId);
  }

  /** The caller's live, unexpired group with the group row locked, inside `tx`. */
  async function lockedFor(tx: Transaction, userId: string, groupId: string, mode: 'share' | 'update') {
    const [hostRow] = await tx.select({ host: groupOrders.hostUserId }).from(groupOrders).where(eq(groupOrders.id, groupId));
    if (!hostRow) return null;
    const state = await safety.load(tx, hostRow.host, mode);
    if (!state || state.group.id !== groupId || expired(state.group)) return null;
    const [member] = await tx
      .select()
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, userId), isNull(groupMembers.leftAt)));
    if (!member) return null;
    return { ...state, member };
  }

  function newCode(): { code: string; hash: string } {
    const token = ids.token();
    const code = token.startsWith(TOKEN_PREFIX) ? token.slice(TOKEN_PREFIX.length) : token;
    return { code, hash: hashGroupCode(code) };
  }

  async function userRow(userId: string) {
    const [u] = await db.select({ email: users.email, isEval: users.isEval }).from(users).where(eq(users.id, userId));
    return u ?? null;
  }

  /* ---------------------------------- view ---------------------------------- */

  async function buildView(userId: string, group: GroupRow, me: MemberRow): Promise<GroupView> {
    const members = await liveMembers(db, group.id);
    const shares = await db.select().from(groupCartShares).where(eq(groupCartShares.groupId, group.id));
    const { cart, lines } = await readCart(db, group.hostUserId);
    const read = await safety.read(group.hostUserId);
    if (!read.ok) throw new Error('group host profile missing');
    const merged = read.value.profile;
    const alloc = allocate(lines, shares, joinOrderOf(members));
    const byUser = new Map(members.map((m) => [m.userId, m] as const));
    const host = members.find((m) => m.role === 'host');

    const share = (m: MemberRow | undefined, quantity: number): GroupShare | null =>
      m ? { member_id: m.id, display_name: m.displayName, quantity, is_you: m.userId === userId } : null;

    const items: GroupLine[] = [];
    const preps: number[] = [];
    for (const line of lines) {
      const dish = catalog.getDish(line.dishId);
      const restaurant = dish ? catalog.getRestaurant(dish.restaurant_id) : null;
      if (!dish || !restaurant) continue;
      const a = alloc.get(line.dishId)!;
      const added_by = [
        ...a.guests.map((g) => share(byUser.get(g.userId), g.quantity)),
        a.host > 0 ? share(host, a.host) : null,
      ].filter((s): s is GroupShare => s !== null);
      preps.push(dish.prep_minutes);
      items.push({
        dish_id: dish.id,
        name: dish.name,
        unit_price: dish.price,
        quantity: line.quantity,
        line_total: dish.price * line.quantity,
        veg_type: dish.veg_type,
        jain_friendly: dish.jain_friendly,
        spice_level: dish.spice_level,
        allergens: [...dish.allergens],
        prep_minutes: dish.prep_minutes,
        added_by,
        // Reasons name the allergen or diet, never the member.
        blocked_reasons: deps.guardrails.blockedReasons(dish, restaurant, merged),
      });
    }
    const restaurantId = (items.length ? cart?.restaurantId : null) ?? group.restaurantId;
    const r = restaurantId ? catalog.getRestaurant(restaurantId) : null;
    return {
      id: group.id,
      role: me.role === 'host' ? 'host' : 'guest',
      you: me.id,
      expires_at: group.expiresAt.toISOString(),
      restaurant: r ? { id: r.id, name: r.name, city: r.city, is_open: r.is_open } : null,
      members: members.map((m) => ({ id: m.id, display_name: m.displayName, role: m.role === 'host' ? 'host' : 'guest', is_you: m.userId === userId })),
      cart: {
        items,
        total: items.reduce((s, i) => s + i.line_total, 0),
        // The ETA is worked out from the host's address, so only the host sees it.
        eta: me.role === 'host' && r && items.length ? cartEta(r, merged.address, preps) : null,
        version: cart?.version ?? 0,
      },
      version: group.version,
      has_blocked_items: items.some((i) => i.blocked_reasons.length > 0),
    };
  }

  async function view(userId: string): Promise<Result<GroupResponse>> {
    const live = await touch(userId);
    if (live) return ok({ group: await buildView(userId, live.group, live.member), ended: null, warnings: [] });
    const [last] = await db
      .select({ reason: groupMembers.leftReason, at: groupMembers.leftAt })
      .from(groupMembers)
      .where(and(eq(groupMembers.userId, userId), isNotNull(groupMembers.leftAt)))
      .orderBy(desc(groupMembers.leftAt))
      .limit(1);
    const ended = last?.at && last.reason ? { reason: last.reason as GroupEndReason, at: last.at.toISOString() } : null;
    return ok({ group: null, ended, warnings: [] });
  }

  /* --------------------------------- create --------------------------------- */

  async function create(userId: string): Promise<Result<GroupLinkResponse>> {
    const user = await userRow(userId);
    if (!user) return err('UNAUTHORIZED', 'Unknown user.');
    // Eval-token users never belong to groups (their behaviour stays exactly as specified).
    if (user.isEval) return err('FEATURE_DISABLED', 'Group orders need a signed-in account.');
    if (await touch(userId)) {
      return err('VALIDATION_ERROR', 'You are already in a group order. Close it or leave it first.');
    }
    const { code, hash } = newCode();
    const now = clock.now();
    let outcome: Result<{ groupId: string }>;
    try {
      outcome = await db.transaction(async (tx): Promise<Result<{ groupId: string }>> => {
        const { cart, lines } = await lockCart(tx, userId, ids, now);
        if (!lines.length) {
          return err('CART_EMPTY', 'Add at least one dish first, so friends know where you are ordering from.', {
            next_step: 'Add a dish, then open the group.',
          });
        }
        const restaurantId = cart.restaurantId ?? catalog.getDish(lines[0]!.dishId)?.restaurant_id ?? null;
        const groupId = ids.id('grp');
        await tx.insert(groupOrders).values({
          id: groupId,
          hostUserId: userId,
          codeHash: hash,
          restaurantId,
          status: 'open',
          version: 1,
          createdAt: now,
          expiresAt: new Date(now.getTime() + GROUP_CODE_TTL_HOURS * 3_600_000),
        });
        await tx.insert(groupMembers).values({
          id: ids.id('gmb'),
          groupId,
          userId,
          role: 'host',
          displayName: displayNameFromEmail(user.email),
          joinedAt: now,
        });
        return ok({ groupId });
      });
    } catch (error) {
      if (isUniqueViolation(error)) return err('VALIDATION_ERROR', 'You are already in a group order. Close it or leave it first.');
      throw error;
    }
    if (!outcome.ok) return outcome;
    const live = await liveMembership(db, userId);
    if (!live) return err('INTERNAL', 'The group was not saved.');
    return ok({ group: await buildView(userId, live.group, live.member), code, path: `/group/${code}` });
  }

  async function newLink(userId: string): Promise<Result<GroupLinkResponse>> {
    const live = await touch(userId);
    if (!live) return notInGroup();
    if (live.member.role !== 'host') return hostOnly('make a new link');
    const { code, hash } = newCode();
    const done = await db.transaction(async (tx) => {
      const locked = await lockedFor(tx, userId, live.group.id, 'update');
      if (!locked) return false;
      await tx.update(groupOrders).set({ codeHash: hash }).where(eq(groupOrders.id, live.group.id));
      return true;
    });
    if (!done) return notInGroup();
    const again = await liveMembership(db, userId);
    if (!again) return notInGroup();
    return ok({ group: await buildView(userId, again.group, again.member), code, path: `/group/${code}` });
  }

  /* ------------------------------- invite, join ------------------------------ */

  async function findByCode(ex: DbExecutor, code: string, lock?: 'update'): Promise<GroupRow | null> {
    if (typeof code !== 'string' || !CODE_PATTERN.test(code)) return null;
    const q = ex.select().from(groupOrders).where(eq(groupOrders.codeHash, hashGroupCode(code))).limit(1);
    const [g] = lock ? await q.for(lock) : await q;
    if (!g || g.status !== 'open' || expired(g)) return null;
    return g;
  }

  async function invite(userId: string, code: string): Promise<Result<GroupInviteResponse>> {
    const g = await findByCode(db, code);
    if (!g) return notFound();
    const members = await liveMembers(db, g.id);
    const host = members.find((m) => m.role === 'host');
    const removed = await db
      .select({ reason: groupMembers.leftReason })
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, g.id), eq(groupMembers.userId, userId)));
    if (removed[0]?.reason === 'removed') return notFound();
    const r = g.restaurantId ? catalog.getRestaurant(g.restaurantId) : null;
    return ok({
      host_name: host?.displayName ?? 'Your host',
      restaurant: r ? { id: r.id, name: r.name, city: r.city, is_open: r.is_open } : null,
      member_count: members.length,
      expires_at: g.expiresAt.toISOString(),
      already_member: members.some((m) => m.userId === userId),
      is_host: g.hostUserId === userId,
    });
  }

  async function join(userId: string, input: JoinGroupRequest): Promise<Result<GroupResponse>> {
    const user = await userRow(userId);
    if (!user) return err('UNAUTHORIZED', 'Unknown user.');
    if (user.isEval) return notFound();
    await touch(userId);
    let outcome: Result<void>;
    try {
      outcome = await db.transaction(async (tx): Promise<Result<void>> => {
        // The group row lock serialises join against place, close and other joins.
        const g = await findByCode(tx, input.code, 'update');
        if (!g) return notFound();
        const [existing] = await tx
          .select()
          .from(groupMembers)
          .where(and(eq(groupMembers.groupId, g.id), eq(groupMembers.userId, userId)));
        if (existing && existing.leftAt === null) return ok(undefined);
        // A removed guest cannot come back with the same link; they look like a wrong code.
        if (existing?.leftReason === 'removed') return notFound();
        const other = await liveMembership(tx, userId);
        if (other) return err('VALIDATION_ERROR', 'You are already in another group order. Leave it first.');
        const members = await liveMembers(tx, g.id);
        if (members.length >= GROUP_MAX_MEMBERS) return err('VALIDATION_ERROR', `This group is full (${GROUP_MAX_MEMBERS} people).`);
        const name = uniqueName(
          cleanDisplayName(input.display_name) ?? displayNameFromEmail(user.email),
          members.map((m) => m.displayName),
        );
        const now = clock.now();
        if (existing) {
          await tx
            .update(groupMembers)
            .set({ leftAt: null, leftReason: null, joinedAt: now, displayName: name })
            .where(eq(groupMembers.id, existing.id));
        } else {
          await tx.insert(groupMembers).values({ id: ids.id('gmb'), groupId: g.id, userId, role: 'guest', displayName: name, joinedAt: now });
        }
        // New member, new stamp: an outstanding preview no longer matches.
        await tx.update(groupOrders).set({ version: sql`${groupOrders.version} + 1` }).where(eq(groupOrders.id, g.id));
        return ok(undefined);
      });
    } catch (error) {
      if (isUniqueViolation(error)) return err('VALIDATION_ERROR', 'You are already in another group order. Leave it first.');
      throw error;
    }
    if (!outcome.ok) return outcome;
    return view(userId);
  }

  /* --------------------------------- dishes --------------------------------- */

  async function setShare(userId: string, input: GroupItemRequest): Promise<Result<GroupResponse>> {
    const quantity = input.quantity;
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 0 || quantity > MAX_QUANTITY) {
      return err('INVALID_QUANTITY', `Quantity must be a whole number from 0 to ${MAX_QUANTITY}.`, {
        details: { quantity, min: 0, max: MAX_QUANTITY },
      });
    }
    const dish = catalog.getDish(String(input.dish_id).trim().toUpperCase());
    if (!dish) return err('DISH_NOT_FOUND', `No dish with id ${String(input.dish_id).slice(0, 40)}.`);
    const live = await touch(userId);
    if (!live) return notInGroup();
    const hostId = live.group.hostUserId;

    for (let attempt = 0; attempt < 3; attempt++) {
      const read = await safety.read(hostId);
      if (!read.ok) return read;
      const outcome = await db.transaction(async (tx): Promise<Result<void> | 'retry'> => {
        const locked = await lockedFor(tx, userId, live.group.id, 'share');
        if (!locked) return notInGroup();
        // Guard with the profile of the group as it is now, not as it was read.
        if (locked.stamp !== read.value.stamp) return 'retry';
        const { cart, lines } = await lockCart(tx, hostId, ids, clock.now());
        const groupRestaurant = (lines.length ? cart.restaurantId : null) ?? locked.group.restaurantId;
        if (quantity > 0 && groupRestaurant && dish.restaurant_id !== groupRestaurant) {
          const name = catalog.getRestaurant(groupRestaurant)?.name ?? groupRestaurant;
          return err('CART_RESTAURANT_CONFLICT', `This group is ordering from ${name}. Pick a dish from its menu.`, {
            details: { cart_restaurant: { id: groupRestaurant, name } },
          });
        }
        const members = await liveMembers(tx, locked.group.id);
        const shares = await tx.select().from(groupCartShares).where(eq(groupCartShares.groupId, locked.group.id));
        const alloc = allocate(lines, shares, joinOrderOf(members));
        const line = lines.find((l) => l.dishId === dish.id);
        const a = alloc.get(dish.id);
        const isHost = locked.member.role === 'host';
        const mine = isHost ? (a?.host ?? 0) : (a?.guests.find((g) => g.userId === userId)?.quantity ?? 0);
        const delta = quantity - mine;
        if (delta > 0) {
          const r = await deps.cart.mutateIn(tx, hostId, { dish_id: dish.id, quantity: delta, mode: 'add' }, read.value.profile);
          if (!r.ok) return r;
        } else if (delta < 0) {
          const r = await deps.cart.mutateIn(tx, hostId, { dish_id: dish.id, quantity: (line?.quantity ?? 0) + delta, mode: 'set' }, read.value.profile);
          if (!r.ok) return r;
        }
        // Store guests' shares as allocated (drops stale ones), then the caller's new share.
        await tx.delete(groupCartShares).where(and(eq(groupCartShares.groupId, locked.group.id), eq(groupCartShares.dishId, dish.id)));
        const next = (a?.guests ?? []).filter((g) => g.userId !== userId);
        if (!isHost && quantity > 0) next.push({ userId, quantity });
        if (next.length) {
          await tx.insert(groupCartShares).values(next.map((g) => ({ groupId: locked.group.id, dishId: dish.id, userId: g.userId, quantity: g.quantity })));
        }
        return ok(undefined);
      });
      if (outcome === 'retry') continue;
      if (!outcome.ok) return outcome;
      return view(userId);
    }
    return err('CONFIRMATION_STALE', 'The group kept changing. Please try again.');
  }

  async function removeLine(userId: string, dishId: string): Promise<Result<GroupResponse>> {
    const live = await touch(userId);
    if (!live) return notInGroup();
    if (live.member.role !== 'host') return hostOnly('remove other people\'s dishes');
    const dish = catalog.getDish(String(dishId).trim().toUpperCase());
    if (!dish) return err('DISH_NOT_FOUND', `No dish with id ${String(dishId).slice(0, 40)}.`);
    const outcome = await db.transaction(async (tx): Promise<Result<void>> => {
      const locked = await lockedFor(tx, userId, live.group.id, 'share');
      if (!locked) return notInGroup();
      const r = await deps.cart.mutateIn(tx, userId, { dish_id: dish.id, quantity: 0, mode: 'set' }, await hostProfile(tx, userId));
      if (!r.ok) return r;
      await tx.delete(groupCartShares).where(and(eq(groupCartShares.groupId, locked.group.id), eq(groupCartShares.dishId, dish.id)));
      return ok(undefined);
    });
    if (!outcome.ok) return outcome;
    return view(userId);
  }

  /* ------------------------------- membership ------------------------------- */

  async function dropGuest(groupId: string, actorId: string, targetUserId: string, reason: 'left' | 'removed'): Promise<Result<void>> {
    return db.transaction(async (tx): Promise<Result<void>> => {
      const locked = await lockedFor(tx, actorId, groupId, 'update');
      if (!locked) return notInGroup();
      const [target] = await tx
        .select()
        .from(groupMembers)
        .where(and(eq(groupMembers.groupId, groupId), eq(groupMembers.userId, targetUserId), isNull(groupMembers.leftAt)));
      if (!target || target.role !== 'guest') return err('NOT_FOUND', 'No such member in this group.');
      await removeShares(tx, locked.group, new Set([targetUserId]));
      await tx.update(groupMembers).set({ leftAt: clock.now(), leftReason: reason }).where(eq(groupMembers.id, target.id));
      await tx.update(groupOrders).set({ version: sql`${groupOrders.version} + 1` }).where(eq(groupOrders.id, groupId));
      return ok(undefined);
    });
  }

  async function removeMember(userId: string, memberId: string): Promise<Result<GroupResponse>> {
    const live = await touch(userId);
    if (!live) return notInGroup();
    if (live.member.role !== 'host') return hostOnly('remove people');
    const [target] = await db
      .select()
      .from(groupMembers)
      .where(and(eq(groupMembers.id, String(memberId)), eq(groupMembers.groupId, live.group.id), isNull(groupMembers.leftAt)));
    if (!target || target.role !== 'guest') return err('NOT_FOUND', 'No such member in this group.');
    const r = await dropGuest(live.group.id, userId, target.userId, 'removed');
    if (!r.ok) return r;
    return view(userId);
  }

  async function leave(userId: string): Promise<Result<GroupResponse>> {
    const live = await touch(userId);
    if (!live) return notInGroup();
    if (live.member.role === 'host') return err('VALIDATION_ERROR', 'The host cannot leave; close the group instead.');
    const r = await dropGuest(live.group.id, userId, userId, 'left');
    if (!r.ok) return r;
    return view(userId);
  }

  async function close(userId: string): Promise<Result<GroupResponse>> {
    const live = await touch(userId);
    if (!live) return notInGroup();
    if (live.member.role !== 'host') return hostOnly('close the group');
    const r = await db.transaction(async (tx): Promise<Result<void>> => {
      const locked = await lockedFor(tx, userId, live.group.id, 'update');
      if (!locked) return notInGroup();
      await endGroup(tx, locked.group, 'closed');
      return ok(undefined);
    });
    if (!r.ok) return r;
    return view(userId);
  }

  async function menu(userId: string): Promise<Result<GetMenuOutput>> {
    const live = await touch(userId);
    if (!live) return notInGroup();
    const { cart, lines } = await readCart(db, live.group.hostUserId);
    const restaurantId = (lines.length ? cart?.restaurantId : null) ?? live.group.restaurantId;
    if (!restaurantId) return err('RESTAURANT_NOT_FOUND', 'The group has no restaurant yet.');
    // The host's catalogue view carries the merged profile, so every member sees what the group can order.
    return catalog.getMenu(live.group.hostUserId, { restaurant_id: restaurantId });
  }

  return {
    view,
    create,
    newLink,
    invite,
    join,
    setShare,
    removeLine,
    removeMember,
    leave,
    close,
    menu,
  };
}

