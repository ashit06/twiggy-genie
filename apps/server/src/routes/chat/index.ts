import { Hono } from 'hono';
import type { Container } from '../../container';
import { notImplemented } from '../../http/errors';
import type { AppEnv } from '../../http/types';

// Owner: lane E. Mounted at /api. POST /chat and POST /chat/confirm stream
// NDJSON ChatStreamEvents (LLD 8.5, contracts/stream.ts). Phase 0 stub.
export function chatRoutes(_container: Container) {
  const app = new Hono<AppEnv>();
  app.post('/chat', (c) => notImplemented(c, 'lane E'));
  app.post('/chat/confirm', (c) => notImplemented(c, 'lane E'));
  return app;
}
