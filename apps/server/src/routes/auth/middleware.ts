import { getCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { SESSION_COOKIE, domainError, type TokenKind } from '@twiggy/contracts';
import type { Container } from '../../container';
import { sendError } from '../../http/errors';
import type { AppEnv } from '../../http/types';
import { crossSiteRejection } from './security';

// Owner: lane A. Protect a route with
//   app.use('/x/*', requireAuth(container, ['session']))
// then read the caller from c.var.auth. Never read a user id from input.

export type TokenSource = 'bearer' | 'cookie';

/** Bearer token from the Authorization header, else the session cookie. */
export function readToken(req: { header(name: string): string | undefined }, cookie: string | undefined): string | null {
  return readCredential(req, cookie)?.token ?? null;
}

/**
 * Where the credential came from. An Authorization header always wins and is
 * never mixed with the cookie: a malformed header gives no token at all.
 */
export function readCredential(
  req: { header(name: string): string | undefined },
  cookie: string | undefined,
): { token: string | null; source: TokenSource } | null {
  const h = req.header('authorization');
  if (h !== undefined) {
    const m = /^Bearer[ \t]+([\x21-\x7e]+)$/i.exec(h.trim());
    return { token: m ? m[1]! : null, source: 'bearer' };
  }
  return cookie ? { token: cookie, source: 'cookie' } : null;
}

/**
 * Authenticate the caller and set c.var.auth; 401 UNAUTHORIZED otherwise.
 * `kinds` limits the accepted token kinds. Hardening:
 *  - the cookie only ever carries a session token, whatever `kinds` says;
 *  - a state-changing request authenticated by the cookie must come from this
 *    site (Origin / Sec-Fetch-Site), which stops cross-site request forgery.
 *    Bearer clients (MCP, scripts) are not browsers and skip that check;
 *  - 401 responses carry `WWW-Authenticate: Bearer`, as MCP clients expect.
 */
export function requireAuth(container: Pick<Container, 'auth' | 'config'>, kinds?: readonly TokenKind[]) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const credential = readCredential(c.req, getCookie(c, SESSION_COOKIE));
    const deny = (invalidToken: boolean) => {
      c.header('WWW-Authenticate', invalidToken ? 'Bearer realm="twiggy", error="invalid_token"' : 'Bearer realm="twiggy"');
      return sendError(c, domainError('UNAUTHORIZED', 'Missing, invalid, expired or revoked token.', {
        next_step: 'Log in again, or send a valid token as "Authorization: Bearer <token>".',
      }));
    };
    if (!credential?.token) return deny(credential !== null);
    let allowed = kinds;
    if (credential.source === 'cookie') {
      allowed = (kinds ?? (['session'] as const)).filter((k) => k === 'session');
      if (allowed.length === 0) return deny(false);
      const rejection = crossSiteRejection(c, container.config.publicBaseUrl);
      if (rejection) return sendError(c, rejection);
    }
    const result = await container.auth.authenticate(credential.token, allowed);
    if (!result.ok) return deny(true);
    c.set('auth', result.value);
    await next();
  });
}
