import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import {
  ORDER_SSE_EVENT,
  OrderDetailResponseSchema,
  OrdersListResponseSchema,
  type OrderStatus,
} from '@twiggy/contracts';
import { isFinalStatus } from '@twiggy/domain';
import type { Container } from '../../container';
import { sendError } from '../../http/errors';
import type { AppEnv } from '../../http/types';
import { requireAuth } from '../auth/middleware';

// Owner: lane C. Mounted at /api (LLD 4, 6):
//   GET /orders               newest first, { orders }
//   GET /orders/:id           track_order shape
//   GET /orders/:id/events    Server-Sent Events, event `status` with the
//                             track_order shape: the current state first, then
//                             one event per change; closes after DELIVERED or
//                             CANCELLED; a comment heartbeat keeps proxies open.
// All three need the session cookie. Another user's order is ORDER_NOT_FOUND.

export interface OrdersRouteOptions {
  /** Milliseconds between SSE heartbeat comments. Default 15 s. */
  heartbeatMs?: number;
}

export const SSE_HEARTBEAT = ': heartbeat\n\n';

export function ordersRoutes(container: Container, opts: OrdersRouteOptions = {}) {
  const heartbeatMs = opts.heartbeatMs ?? 15_000;
  const app = new Hono<AppEnv>();
  const auth = requireAuth(container, ['session']);
  app.use('/orders', auth);
  app.use('/orders/*', auth);

  app.get('/orders', async (c) => {
    const r = await container.orders.list(c.var.auth.userId);
    if (!r.ok) return sendError(c, r.error);
    return c.json(OrdersListResponseSchema.parse({ orders: r.value }));
  });

  app.get('/orders/:id', async (c) => {
    const r = await container.orders.track(c.var.auth.userId, { order_id: c.req.param('id') });
    if (!r.ok) return sendError(c, r.error);
    return c.json(OrderDetailResponseSchema.parse(r.value));
  });

  app.get('/orders/:id/events', async (c) => {
    const { userId } = c.var.auth;
    const orderId = c.req.param('id');
    // Unknown and foreign ids get a plain JSON 404 before any stream opens.
    const exists = await container.orders.track(userId, { order_id: orderId });
    if (!exists.ok) return sendError(c, exists.error);

    return streamSSE(c, async (stream) => {
      let closed = false;
      let lastSent: OrderStatus | null = null;
      let seq = 0;
      let finish!: () => void;
      const finished = new Promise<void>((resolve) => (finish = resolve));
      // Writes run one at a time, in the order they were asked for.
      let queue: Promise<void> = Promise.resolve();
      const enqueue = (job: () => Promise<void>) => {
        queue = queue.then(() => (closed ? undefined : job())).catch(() => close());
      };

      const sendState = async () => {
        const r = await container.orders.track(userId, { order_id: orderId });
        if (closed) return;
        if (!r.ok) return close();
        if (r.value.status !== lastSent) {
          lastSent = r.value.status;
          await stream.writeSSE({
            event: ORDER_SSE_EVENT,
            id: String(++seq),
            data: JSON.stringify(OrderDetailResponseSchema.parse(r.value)),
          });
        }
        if (isFinalStatus(r.value.status)) close();
      };

      // Subscribe before reading the first state, so a change in between is not lost.
      const unsubscribe = container.orderEvents.subscribe(userId, () => enqueue(sendState), orderId);
      const heartbeat = setInterval(() => enqueue(async () => void (await stream.write(SSE_HEARTBEAT))), heartbeatMs);

      function close() {
        if (closed) return;
        closed = true;
        unsubscribe();
        clearInterval(heartbeat);
        finish();
      }

      // Client went away: release the subscription and the timer at once.
      stream.onAbort(close);
      c.req.raw.signal.addEventListener('abort', close, { once: true });

      enqueue(sendState);
      await finished;
    });
  });

  return app;
}
