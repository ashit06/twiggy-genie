import { Hono, type Context } from 'hono';
import type { Container } from '../../container';
import { notImplemented } from '../../http/errors';
import type { AppEnv } from '../../http/types';

// Owner: lane B. Mounted at /api. GET /restaurants, GET /restaurants/:id/menu,
// GET /cart, PATCH /cart/items (LLD 4). Phase 0 stub.
export function commerceRoutes(_container: Container) {
  const app = new Hono<AppEnv>();
  const stub = (c: Context) => notImplemented(c, 'lane B');
  app.get('/restaurants', stub);
  app.get('/restaurants/:id/menu', stub);
  app.get('/cart', stub);
  app.patch('/cart/items', stub);
  return app;
}
