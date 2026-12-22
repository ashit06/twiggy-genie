import { Hono } from 'hono';
import type { Container } from '../../container';
import { notImplemented } from '../../http/errors';
import type { AppEnv } from '../../http/types';

// Owner: lane A. Mounted at /api. POST /eval/token (LLD 4.1). Phase 0 stub.
export function evalRoutes(_container: Container) {
  const app = new Hono<AppEnv>();
  app.post('/eval/token', (c) => notImplemented(c, 'lane A'));
  return app;
}
