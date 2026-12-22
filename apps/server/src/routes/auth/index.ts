import { Hono, type Context } from 'hono';
import type { Container } from '../../container';
import { notImplemented } from '../../http/errors';
import type { AppEnv } from '../../http/types';

// Owner: lane A. Mounted at /api by app.ts. Routes: /auth/signup, /auth/login,
// /auth/logout, /profile, /tokens (LLD 4). Phase 0 stub.
export function authRoutes(_container: Container) {
  const app = new Hono<AppEnv>();
  const stub = (c: Context) => notImplemented(c, 'lane A');
  app.post('/auth/signup', stub);
  app.post('/auth/login', stub);
  app.post('/auth/logout', stub);
  app.get('/profile', stub);
  app.put('/profile', stub);
  app.get('/tokens', stub);
  app.post('/tokens', stub);
  app.delete('/tokens', stub);
  app.delete('/tokens/:id', stub);
  return app;
}
