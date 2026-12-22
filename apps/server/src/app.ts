import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono, type ErrorHandler, type NotFoundHandler } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { DATASET, type ReadyResponse } from '@twiggy/contracts';
import { catalogCounts } from '@twiggy/db';
import type { Container } from './container';
import { sendCode } from './http/errors';
import { mountIsolated } from './http/mount';
import type { AppEnv } from './http/types';
import { authRoutes } from './routes/auth';
import { evalRoutes } from './routes/eval';
import { commerceRoutes } from './routes/commerce';
import { ordersRoutes } from './routes/orders';
import { chatRoutes } from './routes/chat';
import { mcpRoutes } from './mcp';

// Every route module is mounted here once, so lanes never edit this file.
// Each module owns the path prefixes listed below (LLD 4) and is mounted in
// isolation: its middleware, even `use('*', ...)`, sees only its own paths.
// A module route outside its prefixes is unreachable (404); a test in
// app.test.ts fails if one is declared. New top-level paths go through the
// integrator.

export const ROUTE_MODULES = [
  { name: 'auth', base: '/api', prefixes: ['/api/auth', '/api/profile', '/api/tokens'], factory: authRoutes },
  { name: 'eval', base: '/api', prefixes: ['/api/eval'], factory: evalRoutes },
  { name: 'commerce', base: '/api', prefixes: ['/api/restaurants', '/api/cart'], factory: commerceRoutes },
  { name: 'orders', base: '/api', prefixes: ['/api/orders'], factory: ordersRoutes },
  { name: 'chat', base: '/api', prefixes: ['/api/chat'], factory: chatRoutes },
  { name: 'mcp', base: '/mcp', prefixes: ['/mcp'], factory: mcpRoutes },
] as const;

const apiNotFound: NotFoundHandler<AppEnv> = (c) => sendCode(c, 'NOT_FOUND', 'No such API route.');
const onError: ErrorHandler<AppEnv> = (error, c) => {
  console.error('[server] unhandled error', error instanceof Error ? error.message : error);
  return sendCode(c, 'INTERNAL', 'Something went wrong.');
};

export function createApp(container: Container) {
  const app = new Hono<AppEnv>();

  app.get('/healthz', (c) => c.json({ ok: true as const }));

  app.get('/readyz', async (c) => {
    try {
      const counts = await catalogCounts(container.db.db);
      const ready = counts.restaurants === DATASET.RESTAURANTS;
      const body: ReadyResponse = {
        ok: ready,
        restaurants: counts.restaurants,
        reason: ready ? null : `Expected ${DATASET.RESTAURANTS} restaurants, found ${counts.restaurants}. Run db:migrate and db:seed.`,
      };
      return c.json(body, ready ? 200 : 503);
    } catch {
      const body: ReadyResponse = { ok: false, restaurants: null, reason: 'Database unreachable or not migrated.' };
      return c.json(body, 503);
    }
  });

  for (const m of ROUTE_MODULES) {
    mountIsolated(app, m.base, m.prefixes, m.factory(container), { notFound: apiNotFound, onError });
  }

  app.all('/api/*', apiNotFound);

  const webDist = container.config.webDist;
  if (webDist && existsSync(join(webDist, 'index.html'))) {
    const indexHtml = readFileSync(join(webDist, 'index.html'), 'utf8');
    app.use('/*', serveStatic({ root: webDist }));
    // Single-page app: unknown GETs outside /api and /mcp get index.html.
    app.get('*', (c) => c.html(indexHtml));
  }

  app.notFound((c) => sendCode(c, 'NOT_FOUND', 'Not found.'));
  app.onError(onError);

  return app;
}
