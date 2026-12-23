import { createHash } from 'node:crypto';
import { and, asc, eq, inArray, isNull } from 'drizzle-orm';
import { ok, type Profile, type ProfileService, type Result } from '@twiggy/contracts';
import { groupCartShares, groupMembers, groupOrders, profiles, type Database, type DbExecutor, type Transaction } from '@twiggy/db';
import { mergeGroupProfile } from '../guardrails';
import type { OrderGroupHooks } from '../orders/service';
import { profileFromRow } from '../profile/repo';

// B4: the one place the merged group profile is built. The cart, catalogue
// and order services receive it through the profile service they already
// use (`profileService(raw)`), so every existing guard runs unchanged on the
// union of members' allergens and the strictest diet.
//
// A group counts for safety from creation until it is closed or its order is
// placed, including after its 24-hour code has expired: an expired group is
// closed (and its guests' dishes removed) in one transaction at the next
// touch, never silently dropped. That keeps it fail-closed.
//
// Lock order for every group writer: group row, then members' profiles, then
// the host's cart row.

export type GroupRow = typeof groupOrders.$inferSelect;

export interface GroupState {
  group: GroupRow;
  /** Live guests' own profiles, by user id. */
  guests: Profile[];
  /** Changes whenever membership or a member's diet or allergens change. */
  stamp: string;
}

export interface GroupSafety extends OrderGroupHooks {
  /** The open group hosted by `hostId`, read inside `tx` with the given lock, or null. */
  load(ex: DbExecutor, hostId: string, lock?: 'share' | 'update'): Promise<GroupState | null>;
  /** A profile service whose get() returns the merged profile for hosts of an open group. update and summary stay the user's own. */
  profileService(raw: ProfileService): ProfileService;
}

function stampOf(group: GroupRow, guests: readonly Profile[]): string {
  const payload = JSON.stringify([
    group.id,
    group.version,
    guests.map((p) => [p.user_id, p.diet, [...p.allergens].sort(), [...p.custom_allergens].sort()]),
  ]);
  return `grp:${createHash('sha256').update(payload).digest('hex')}`;
}

export function createGroupSafety(deps: { db: Database; profiles: Pick<ProfileService, 'get'> }): GroupSafety {
  async function load(ex: DbExecutor, hostId: string, lock?: 'share' | 'update'): Promise<GroupState | null> {
    const q = ex
      .select()
      .from(groupOrders)
      .where(and(eq(groupOrders.hostUserId, hostId), eq(groupOrders.status, 'open')))
      .limit(1);
    const [group] = lock ? await q.for(lock) : await q;
    if (!group) return null;
    const members = await ex
      .select({ userId: groupMembers.userId })
      .from(groupMembers)
      .where(and(eq(groupMembers.groupId, group.id), isNull(groupMembers.leftAt), eq(groupMembers.role, 'guest')))
      .orderBy(asc(groupMembers.userId));
    const ids = members.map((m) => m.userId);
    let rows: (typeof profiles.$inferSelect)[] = [];
    if (ids.length) {
      const pq = ex.select().from(profiles).where(inArray(profiles.userId, ids)).orderBy(asc(profiles.userId));
      // Share locks keep a member's allergy change from committing before this order does.
      rows = lock ? await pq.for('share') : await pq;
    }
    const guests = rows.map(profileFromRow);
    return { group, guests, stamp: stampOf(group, guests) };
  }

  async function read(userId: string): Promise<Result<{ profile: Profile; stamp: string | null }>> {
    const own = await deps.profiles.get(userId);
    if (!own.ok) return own;
    const state = await load(deps.db, userId);
    if (!state) return ok({ profile: own.value, stamp: null });
    return ok({ profile: mergeGroupProfile(own.value, state.guests), stamp: state.stamp });
  }

  return {
    load,
    read,
    async lock(tx: Transaction, userId: string, mode: 'share' | 'update') {
      return (await load(tx, userId, mode))?.stamp ?? null;
    },
    async placed(tx: Transaction, userId: string, orderId: string, now: Date) {
      const [group] = await tx
        .update(groupOrders)
        .set({ status: 'placed', closedAt: now, orderId })
        .where(and(eq(groupOrders.hostUserId, userId), eq(groupOrders.status, 'open')))
        .returning({ id: groupOrders.id });
      if (!group) return;
      await tx
        .update(groupMembers)
        .set({ leftAt: now, leftReason: 'placed' })
        .where(and(eq(groupMembers.groupId, group.id), isNull(groupMembers.leftAt)));
      await tx.delete(groupCartShares).where(eq(groupCartShares.groupId, group.id));
    },
    profileService(raw: ProfileService): ProfileService {
      return {
        async get(userId) {
          const r = await read(userId);
          return r.ok ? ok(r.value.profile) : r;
        },
        update: (userId, input) => raw.update(userId, input),
        summary: (userId) => raw.summary(userId),
      };
    },
  };
}
