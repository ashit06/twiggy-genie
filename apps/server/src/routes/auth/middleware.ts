import { getCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { SESSION_COOKIE, type TokenKind } from '@twiggy/contracts';
import type { Container } from '../../container';
import { sendError } from '../../http/errors';
import type { AppEnv } from '../../http/types';

// Owner: lane A. Phase 0 gives a working version on top of AuthService so
// other lanes can protect their routes now: `app.use('/x/*', requireAuth(c, ['session']))`.
// Lane A may harden it (Origin check on state-changing cookie requests, etc.).

/** Bearer token from the Authorization header, else the session cookie. */
export function readToken(req: { header(name: string): string | undefined }, cookie: string | undefined): string | null {
  const h = req.header('authorization');
  if (h) {
    const m = /^Bearer\s+(\S+)$/i.exec(h.trim());
    return m ? m[1]! : null;
  }
  return cookie ?? null;
}

/**
 * Authenticate the caller and set c.var.auth. 401 with UNAUTHORIZED otherwise.
 * `kinds` limits which token kinds are accepted (session cookie vs bearer tokens).
 */
export function requireAuth(container: Container, kinds?: readonly TokenKind[]) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const token = readToken(c.req, getCookie(c, SESSION_COOKIE));
    const result = await container.auth.authenticate(token, kinds);
    if (!result.ok) return sendError(c, result.error);
    c.set('auth', result.value);
    await next();
  });
}
