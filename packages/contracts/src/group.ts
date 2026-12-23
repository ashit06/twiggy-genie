import { z } from 'zod';
import { CartItemSchema, EtaSchema, MoneySchema, RestaurantRefSchema } from './entities';
import { WarningSchema } from './errors';

// B4 group orders over a shared link (additive; LLD 11). REST only: no MCP
// tool is added or renamed. Members see display names and who added what,
// never another member's email, address or allergen list.

export const GROUP_CODE_TTL_HOURS = 24;
/** Members of one group, host included. */
export const GROUP_MAX_MEMBERS = 12;

export const GroupRoleSchema = z.enum(['host', 'guest']);
export type GroupRole = z.infer<typeof GroupRoleSchema>;

/** Why the caller's latest group ended. */
export const GroupEndReasonSchema = z.enum(['left', 'removed', 'closed', 'placed', 'expired']);
export type GroupEndReason = z.infer<typeof GroupEndReasonSchema>;

export const GroupMemberSchema = z.object({
  id: z.string(),
  display_name: z.string(),
  role: GroupRoleSchema,
  is_you: z.boolean(),
});
export type GroupMember = z.infer<typeof GroupMemberSchema>;

export const GroupShareSchema = z.object({
  member_id: z.string(),
  display_name: z.string(),
  quantity: z.number().int().min(1).max(50),
  is_you: z.boolean(),
});
export type GroupShare = z.infer<typeof GroupShareSchema>;

export const GroupLineSchema = CartItemSchema.extend({
  /** Who added how many. Sums to `quantity`. */
  added_by: z.array(GroupShareSchema),
  /** Why this line cannot be ordered for the group right now, e.g. ["Contains peanut"]. Never says who. */
  blocked_reasons: z.array(z.string()),
});
export type GroupLine = z.infer<typeof GroupLineSchema>;

export const GroupViewSchema = z.object({
  id: z.string(),
  /** The caller's role. */
  role: GroupRoleSchema,
  you: z.string().describe('The caller\'s member id'),
  expires_at: z.string(),
  restaurant: RestaurantRefSchema.nullable(),
  members: z.array(GroupMemberSchema),
  cart: z.object({
    items: z.array(GroupLineSchema),
    total: MoneySchema,
    eta: EtaSchema.nullable(),
    version: z.number().int(),
  }),
  /** Membership version; changes when someone joins, leaves or is removed. */
  version: z.number().int(),
  /** True when some line is blocked for the group; preview will refuse the cart. */
  has_blocked_items: z.boolean(),
});
export type GroupView = z.infer<typeof GroupViewSchema>;

/** GET /api/group and most group mutations. */
export const GroupResponseSchema = z.object({
  group: GroupViewSchema.nullable(),
  /** Set when the caller has no live group and their latest one ended. */
  ended: z.object({ reason: GroupEndReasonSchema, at: z.string() }).nullable(),
  warnings: z.array(WarningSchema),
});
export type GroupResponse = z.infer<typeof GroupResponseSchema>;

/** POST /api/group (create) and POST /api/group/link (new code). The code is shown once and stored hashed. */
export const GroupLinkResponseSchema = z.object({
  group: GroupViewSchema,
  code: z.string(),
  /** Path of the join page, `/group/<code>`. */
  path: z.string(),
});
export type GroupLinkResponse = z.infer<typeof GroupLinkResponseSchema>;

/** GET /api/group/invite/:code: what the join page shows before joining. */
export const GroupInviteResponseSchema = z.object({
  host_name: z.string(),
  restaurant: RestaurantRefSchema.nullable(),
  member_count: z.number().int(),
  expires_at: z.string(),
  /** The caller is already in this group. */
  already_member: z.boolean(),
  /** The caller is the host. */
  is_host: z.boolean(),
});
export type GroupInviteResponse = z.infer<typeof GroupInviteResponseSchema>;

export const JoinGroupRequestSchema = z.object({
  code: z.string().min(1).max(200),
  /** Optional name to show the group; defaults to one derived from the email. */
  display_name: z.string().max(40).optional(),
});
export type JoinGroupRequest = z.infer<typeof JoinGroupRequestSchema>;

/** PATCH /api/group/items: set the caller's own share of a dish (0 removes it). */
export const GroupItemRequestSchema = z.object({
  dish_id: z.string().min(1).max(40),
  quantity: z.number(),
});
export type GroupItemRequest = z.infer<typeof GroupItemRequestSchema>;
