import { Hono, type Context } from 'hono';
import type { Container } from '../../container';
import { notImplemented } from '../../http/errors';
import type { AppEnv } from '../../http/types';

// Owner: lane C. Mounted at /api. GET /orders, GET /orders/:id,
// GET /orders/:id/events (SSE, current state first) (LLD 4, 6). Phase 0 stub.
export function ordersRoutes(_container: Container) {
  const app = new Hono<AppEnv>();
  const stub = (c: Context) => notImplemented(c, 'lane C');
  app.get('/orders', stub);
  app.get('/orders/:id', stub);
  app.get('/orders/:id/events', stub);
  return app;
}
