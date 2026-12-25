import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Hono, type ErrorHandler, type NotFoundHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { serveStatic } from '@hono/node-server/serve-static';
import { DATASET, domainError, type IdGenerator, type ReadyResponse } from '@twiggy/contracts';
import { catalogCounts } from '@twiggy/db';
import type { Container } from './container';
import { sendCode, sendError } from './http/errors';
import { mountIsolated } from './http/mount';
import type { AppEnv } from './http/types';
import { authRoutes } from './routes/auth';
import { evalRoutes } from './routes/eval';
import { commerceRoutes } from './routes/commerce';
import { ordersRoutes } from './routes/orders';
import { chatRoutes } from './routes/chat';
import { groupRoutes } from './routes/group';
import { mcpRoutes } from './mcp';

// Every route module is mounted here once.
// Each module owns the path prefixes listed below (LLD 4) and is mounted in
// isolation: its middleware, even `use('*', ...)`, sees only its own paths.
// A module route outside its prefixes is unreachable (404); a test in
// app.test.ts fails if one is declared. Add new top-level
// paths here.

export const ROUTE_MODULES = [
  { name: 'auth', base: '/api', prefixes: ['/api/auth', '/api/profile', '/api/tokens'], factory: authRoutes },
  { name: 'eval', base: '/api', prefixes: ['/api/eval'], factory: evalRoutes },
  { name: 'commerce', base: '/api', prefixes: ['/api/restaurants', '/api/cart'], factory: commerceRoutes },
  { name: 'orders', base: '/api', prefixes: ['/api/orders'], factory: ordersRoutes },
  { name: 'chat', base: '/api', prefixes: ['/api/chat'], factory: chatRoutes },
  { name: 'group', base: '/api', prefixes: ['/api/group'], factory: groupRoutes },
  { name: 'mcp', base: '/mcp', prefixes: ['/mcp'], factory: mcpRoutes },
] as const;

/** Largest request body any route accepts (B.md item 8). Auth routes keep their own 16 KiB cap. */
export const MAX_BODY_BYTES = 64 * 1024;

const apiNotFound: NotFoundHandler<AppEnv> = (c) => sendCode(c, 'NOT_FOUND', 'No such API route.');

/**
 * Unhandled errors: the client gets INTERNAL with a reference id; the log gets
 * that id and the error class only. Never error.message: a driver message can
 * hold the failed query and its parameters, i.e. user data (A.md).
 */
export function internalErrorHandler(ids: IdGenerator, log: (line: string) => void = (l) => console.error(l)): ErrorHandler<AppEnv> {
  return (error, c) => {
    const reference = ids.id('call');
    const kind = error instanceof Error ? error.constructor.name || error.name : typeof error;
    log(`[server] unhandled error ${kind} reference=${reference} ${c.req.method}`);
    return sendError(c, domainError('INTERNAL', 'Something went wrong.', { details: { reference } }));
  };
}

export function createApp(container: Container, opts: { log?: (line: string) => void } = {}) {
  const app = new Hono<AppEnv>();
  const onError = internalErrorHandler(container.ids, opts.log);

  // Security headers on every response. Scripts come only from this site and
  // no other site may frame it, so a click on Confirm cannot be hijacked.
  // The microphone stays allowed for voice input.
  app.use(
    '*',
    secureHeaders({
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
      xFrameOptions: 'DENY',
      referrerPolicy: 'no-referrer',
      permissionsPolicy: { camera: [], geolocation: [], payment: [], microphone: ['self'] },
      strictTransportSecurity: 'max-age=15552000',
      crossOriginResourcePolicy: false,
    }),
  );

  // API answers hold a user's profile, cart and orders: never cache them.
  app.use('/api/*', async (c, next) => {
    await next();
    if (!c.res.headers.has('Cache-Control')) c.res.headers.set('Cache-Control', 'no-store');
  });

  // One body cap for every route, in the shared error shape (no new error code:
  // 400 VALIDATION_ERROR, as the auth module's own 16 KiB cap answers).
  app.use(
    '*',
    bodyLimit({
      maxSize: MAX_BODY_BYTES,
      onError: (c) => sendCode(c, 'VALIDATION_ERROR', `Request body is larger than ${MAX_BODY_BYTES / 1024} KB.`),
    }),
  );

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

  app.all('/api', apiNotFound);
  app.all('/api/*', apiNotFound);
  // MCP clients probe OAuth discovery after a 401 (D.md request 2). We have no
  // OAuth server, so answer JSON 404 here, never the SPA's index.html.
  app.all('/.well-known/*', (c) => sendCode(c, 'NOT_FOUND', 'No such resource.'));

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
