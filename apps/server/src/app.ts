import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { DATASET, type ReadyResponse } from '@twiggy/contracts';
import { catalogCounts } from '@twiggy/db';
import type { Container } from './container';
import { sendCode } from './http/errors';
import type { AppEnv } from './http/types';
import { authRoutes } from './routes/auth';
import { evalRoutes } from './routes/eval';
import { commerceRoutes } from './routes/commerce';
import { ordersRoutes } from './routes/orders';
import { chatRoutes } from './routes/chat';
import { mcpRoutes } from './mcp';

// Every route module is mounted here once, so lanes never edit this file.
// Each module owns its paths under /api (or /mcp).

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

  app.route('/api', authRoutes(container));
  app.route('/api', evalRoutes(container));
  app.route('/api', commerceRoutes(container));
  app.route('/api', ordersRoutes(container));
  app.route('/api', chatRoutes(container));
  app.route('/mcp', mcpRoutes(container));

  app.all('/api/*', (c) => sendCode(c, 'NOT_FOUND', 'No such API route.'));

  const webDist = container.config.webDist;
  if (webDist && existsSync(join(webDist, 'index.html'))) {
    const indexHtml = readFileSync(join(webDist, 'index.html'), 'utf8');
    app.use('/*', serveStatic({ root: webDist }));
    // Single-page app: unknown GETs outside /api and /mcp get index.html.
    app.get('*', (c) => c.html(indexHtml));
  }

  app.notFound((c) => sendCode(c, 'NOT_FOUND', 'Not found.'));
  app.onError((error, c) => {
    console.error('[server] unhandled error', error instanceof Error ? error.message : error);
    return sendCode(c, 'INTERNAL', 'Something went wrong.');
  });

  return app;
}
