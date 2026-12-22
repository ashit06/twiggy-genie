import { Hono } from 'hono';
import type { Container } from '../container';
import { notImplemented } from '../http/errors';
import type { AppEnv } from '../http/types';

// Owner: lane D. Mounted at /mcp by app.ts. Build it with createMcpHandler from
// @modelcontextprotocol/server and call `handler.fetch(c.req.raw, { authInfo })`
// after bearer auth. Register each tool with toolInputSchema(name) and
// TOOLS[name].output / .annotations from @twiggy/contracts. Phase 0 stub.
export function mcpRoutes(_container: Container) {
  const app = new Hono<AppEnv>();
  app.all('/', (c) => notImplemented(c, 'lane D'));
  return app;
}
