import { Hono, type Context } from 'hono';
import {
  GroupInviteResponseSchema,
  GroupItemRequestSchema,
  GroupLinkResponseSchema,
  GroupResponseSchema,
  JoinGroupRequestSchema,
  MenuResponseSchema,
  domainError,
  type Result,
} from '@twiggy/contracts';
import type { Container } from '../../container';
import { sendError } from '../../http/errors';
import type { AppEnv } from '../../http/types';
import { limitBody, noStore, parseBody } from '../auth/http';
import { requireAuth } from '../auth/middleware';
import { clientIp, RateLimiter, sendRateLimited, type RateLimitRule } from '../auth/rate-limit';

// B4 group orders (LLD 11). Mounted at /api, owns /api/group. Session cookie
// only: MCP, eval and internal tokens never reach these routes, and eval
// users never belong to a group. Routes parse, call the group service and
// validate the output against the contract; no safety rule lives here.
//
//   GET    /group                  the caller's live group, or why it ended
//   POST   /group                  host: open a group from the cart (code shown once)
//   POST   /group/link             host: replace the code (the old link stops working)
//   GET    /group/invite/:code     join page summary          (rate limited)
//   POST   /group/join             {code, display_name?}      (rate limited)
//   GET    /group/menu             group restaurant's menu, checked for the whole group
//   PATCH  /group/items            {dish_id, quantity}: set your own share, 0 removes
//   DELETE /group/items/:dishId    host: remove a whole line
//   DELETE /group/members/:id      host: remove a guest
//   POST   /group/leave            guest
//   POST   /group/close            host

/** Join attempts per client IP and per user: a burst of 10, then one every 6 seconds. */
export const GROUP_JOIN_LIMIT: RateLimitRule = { capacity: 10, refillPerSecond: 1 / 6 };

export function groupRoutes(container: Container) {
  const app = new Hono<AppEnv>();
  const session = requireAuth(container, ['session']);
  const byIp = new RateLimiter(GROUP_JOIN_LIMIT, container.clock);
  const byUser = new RateLimiter(GROUP_JOIN_LIMIT, container.clock);
  app.use('*', noStore());
  app.use('*', limitBody());
  app.use('/group', session);
  app.use('/group/*', session);

  const groups = container.groups;
  const disabled = (c: Context) => sendError(c, domainError('FEATURE_DISABLED', 'Group orders need SERVICES=real.'));

  const send = <T>(c: Context, r: Result<T>, schema: { parse(v: unknown): unknown }, status: 200 | 201 = 200) =>
    r.ok ? c.json(schema.parse(r.value) as object, status) : sendError(c, r.error);

  /** Both limits are taken on every attempt, so neither many IPs nor many accounts help a guesser. */
  const limited = (c: Context<AppEnv>) => {
    const ip = byIp.take(clientIp(c));
    const user = byUser.take(c.var.auth.userId);
    if (!ip.ok) return sendRateLimited(c, ip.retryAfterSeconds);
    if (!user.ok) return sendRateLimited(c, user.retryAfterSeconds);
    return null;
  };

  app.get('/group', async (c) => {
    if (!groups) return c.json(GroupResponseSchema.parse({ group: null, ended: null, warnings: [] }));
    return send(c, await groups.view(c.var.auth.userId), GroupResponseSchema);
  });

  app.post('/group', async (c) => {
    if (!groups) return disabled(c);
    return send(c, await groups.create(c.var.auth.userId), GroupLinkResponseSchema, 201);
  });

  app.post('/group/link', async (c) => {
    if (!groups) return disabled(c);
    return send(c, await groups.newLink(c.var.auth.userId), GroupLinkResponseSchema);
  });

  app.get('/group/invite/:code', async (c) => {
    if (!groups) return disabled(c);
    const stop = limited(c);
    if (stop) return stop;
    return send(c, await groups.invite(c.var.auth.userId, c.req.param('code')), GroupInviteResponseSchema);
  });

  app.post('/group/join', async (c) => {
    if (!groups) return disabled(c);
    const stop = limited(c);
    if (stop) return stop;
    const body = await parseBody(c, JoinGroupRequestSchema);
    if (!body.ok) return body.response;
    return send(c, await groups.join(c.var.auth.userId, body.value), GroupResponseSchema);
  });

  app.get('/group/menu', async (c) => {
    if (!groups) return disabled(c);
    return send(c, await groups.menu(c.var.auth.userId), MenuResponseSchema);
  });

  app.patch('/group/items', async (c) => {
    if (!groups) return disabled(c);
    const body = await parseBody(c, GroupItemRequestSchema);
    if (!body.ok) return body.response;
    return send(c, await groups.setShare(c.var.auth.userId, body.value), GroupResponseSchema);
  });

  app.delete('/group/items/:dishId', async (c) => {
    if (!groups) return disabled(c);
    return send(c, await groups.removeLine(c.var.auth.userId, c.req.param('dishId')), GroupResponseSchema);
  });

  app.delete('/group/members/:id', async (c) => {
    if (!groups) return disabled(c);
    return send(c, await groups.removeMember(c.var.auth.userId, c.req.param('id')), GroupResponseSchema);
  });

  app.post('/group/leave', async (c) => {
    if (!groups) return disabled(c);
    return send(c, await groups.leave(c.var.auth.userId), GroupResponseSchema);
  });

  app.post('/group/close', async (c) => {
    if (!groups) return disabled(c);
    return send(c, await groups.close(c.var.auth.userId), GroupResponseSchema);
  });

  return app;
}
