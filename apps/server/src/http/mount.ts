import { Hono, type Context, type ErrorHandler, type NotFoundHandler } from 'hono';
import type { AppEnv } from './types';

/**
 * Mount a route module so that only requests under the paths it owns reach it.
 *
 * `app.route('/api', module)` merges every module's middleware into one router:
 * a module's `use('*', ...)` would then run for every route mounted after it
 * (for example the auth module's auth guard on the unauthenticated eval-token endpoint).
 * Here each module keeps its own router, and the parent forwards a request to
 * it only when the path starts with one of `prefixes`.
 *
 * @param base     where the module is mounted ('/api' or '/mcp')
 * @param prefixes the full paths the module owns, e.g. ['/api/auth', '/api/profile']
 */
export function mountIsolated(
  app: Hono<AppEnv>,
  base: string,
  prefixes: readonly string[],
  module: Hono<AppEnv>,
  handlers: { notFound: NotFoundHandler<AppEnv>; onError: ErrorHandler<AppEnv> },
): void {
  const own = new Hono<AppEnv>();
  own.route(base, module);
  own.notFound(handlers.notFound);
  own.onError(handlers.onError);
  const forward = (c: Context<AppEnv>) => own.fetch(c.req.raw, c.env);
  for (const prefix of prefixes) {
    app.all(prefix, forward);
    app.all(`${prefix}/*`, forward);
  }
}

/** Whether `path` lies under one of `prefixes` (the prefix itself or below it). */
export function ownsPath(prefixes: readonly string[], path: string): boolean {
  return prefixes.some((p) => path === p || path.startsWith(`${p}/`));
}
