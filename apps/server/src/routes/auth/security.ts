import type { Context } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { createMiddleware } from 'hono/factory';
import { SESSION_COOKIE, SESSION_TTL_DAYS, domainError, type DomainError } from '@twiggy/contracts';
import { sendError } from '../../http/errors';
import type { AppEnv } from '../../http/types';

// Cookie settings and cross-site request protection for cookie-authenticated
// requests (HLD: httpOnly, Secure, SameSite=Lax, Origin checked on
// state-changing requests). Bearer clients send no cookie and are not
// affected: a browser on another site cannot attach our bearer token.

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

export function isSafeMethod(method: string): boolean {
  return SAFE_METHODS.has(method.toUpperCase());
}

const firstValue = (v: string | undefined) => v?.split(',')[0]?.trim().toLowerCase() || undefined;

function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin;
  } catch {
    return null;
  }
}

/**
 * Whether the browser reached us over HTTPS: directly, or through a proxy that
 * terminated TLS (X-Forwarded-Proto / Forwarded), or on the configured public
 * HTTPS host. Decides the cookie's Secure flag, so the same build works on
 * http://localhost and behind an HTTPS proxy.
 */
export function isHttpsRequest(c: Context, publicBaseUrl?: string): boolean {
  if (new URL(c.req.url).protocol === 'https:') return true;
  if (firstValue(c.req.header('x-forwarded-proto')) === 'https') return true;
  const forwarded = c.req.header('forwarded');
  if (forwarded && /(?:^|[;,\s])proto=(?:"?)https\b/i.test(forwarded)) return true;
  if (publicBaseUrl) {
    try {
      const pub = new URL(publicBaseUrl);
      const host = firstValue(c.req.header('x-forwarded-host')) ?? c.req.header('host')?.toLowerCase();
      if (pub.protocol === 'https:' && host && host === pub.host.toLowerCase()) return true;
    } catch {
      // ignore a malformed PUBLIC_BASE_URL
    }
  }
  return false;
}

/** Origins that count as "this site" for this request. */
export function allowedOrigins(c: Context, publicBaseUrl?: string): Set<string> {
  const out = new Set<string>();
  const self = originOf(c.req.url);
  if (self) out.add(self);
  for (const host of [c.req.header('host'), firstValue(c.req.header('x-forwarded-host'))]) {
    if (!host) continue;
    for (const scheme of ['http', 'https']) {
      const o = originOf(`${scheme}://${host}`);
      if (o) out.add(o);
    }
  }
  if (publicBaseUrl) {
    const o = originOf(publicBaseUrl);
    if (o) out.add(o);
  }
  return out;
}

/**
 * Cross-site check for a state-changing request that relies on the session
 * cookie. Same approach as Go's CrossOriginProtection: an Origin header must
 * name this site; without Origin, Sec-Fetch-Site must be same-origin or none;
 * with neither header the caller is not a browser and passes.
 * Returns null when the request may proceed.
 */
export function crossSiteRejection(c: Context, publicBaseUrl?: string): DomainError | null {
  if (isSafeMethod(c.req.method)) return null;
  const blocked = () =>
    domainError('UNAUTHORIZED', 'Cross-site request blocked.', {
      details: { reason: 'origin_mismatch' },
      next_step: 'Send the request from the Twiggy web app, or use a bearer token.',
    });
  const origin = c.req.header('origin');
  if (origin !== undefined) {
    const o = originOf(origin.trim());
    return o && allowedOrigins(c, publicBaseUrl).has(o) ? null : blocked();
  }
  const site = c.req.header('sec-fetch-site')?.trim().toLowerCase();
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return blocked();
  return null;
}

/** Middleware form, for endpoints that set or clear the cookie (login, signup, logout). */
export function sameSiteOnly(publicBaseUrl?: string) {
  return createMiddleware<AppEnv>(async (c, next) => {
    const rejection = crossSiteRejection(c, publicBaseUrl);
    if (rejection) return sendError(c, rejection);
    await next();
  });
}

export function setSessionCookie(c: Context, token: string, publicBaseUrl?: string): void {
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    secure: isHttpsRequest(c, publicBaseUrl),
    maxAge: SESSION_TTL_DAYS * 86_400,
  });
}

export function clearSessionCookie(c: Context, publicBaseUrl?: string): void {
  deleteCookie(c, SESSION_COOKIE, { path: '/', httpOnly: true, sameSite: 'Lax', secure: isHttpsRequest(c, publicBaseUrl) });
}

/** Marks a browser that has logged in before; see TrustedDevices. Not a credential. */
export const DEVICE_COOKIE = 'twg_device';
const DEVICE_TTL_DAYS = 365;

export function setDeviceCookie(c: Context, deviceId: string, publicBaseUrl?: string): void {
  setCookie(c, DEVICE_COOKIE, deviceId, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/api/auth',
    secure: isHttpsRequest(c, publicBaseUrl),
    maxAge: DEVICE_TTL_DAYS * 86_400,
  });
}
