import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import {
  AuthResponseSchema,
  CreateTokenRequestSchema,
  CreateTokenResponseSchema,
  LoginRequestSchema,
  ProfileResponseSchema,
  ProfileUpdateSchema,
  RevokeTokenRequestSchema,
  SESSION_COOKIE,
  SignupRequestSchema,
  TokenListResponseSchema,
} from '@twiggy/contracts';
import type { Container } from '../../container';
import { sendError } from '../../http/errors';
import type { AppEnv } from '../../http/types';
import { limitBody, noStore, parseBody } from './http';
import { requireAuth, readCredential } from './middleware';
import { clientIp, RATE_LIMITS, RateLimiter, sendRateLimited, TrustedDevices } from './rate-limit';
import { clearSessionCookie, DEVICE_COOKIE, sameSiteOnly, setDeviceCookie, setSessionCookie } from './security';

// Mounted at /api by app.ts. Routes (LLD 4):
//   POST /auth/signup, /auth/login, /auth/logout; GET /auth/me
//   GET, PUT /profile
//   GET, POST, DELETE /tokens; DELETE /tokens/:id
// The session token travels only in the httpOnly cookie.
export function authRoutes(container: Container) {
  const app = new Hono<AppEnv>();
  const base = container.config.publicBaseUrl;
  const limits = {
    login: new RateLimiter(RATE_LIMITS.login, container.clock),
    loginEmail: new RateLimiter(RATE_LIMITS.loginEmail, container.clock),
    loginDevice: new RateLimiter(RATE_LIMITS.loginDevice, container.clock),
    signup: new RateLimiter(RATE_LIMITS.signup, container.clock),
  };
  const session = requireAuth(container, ['session']);
  const devices = new TrustedDevices();
  /** Keep (or start) trusting this browser for this email after a successful sign-in. */
  const trustDevice = (c: Parameters<typeof setDeviceCookie>[0], email: string) => {
    const current = getCookie(c, DEVICE_COOKIE);
    const deviceId = current && devices.isTrusted(current, email) ? current : container.ids.token();
    devices.trust(deviceId, email);
    setDeviceCookie(c, deviceId, base);
  };

  app.use('*', noStore());
  app.use('*', limitBody());

  app.post('/auth/signup', sameSiteOnly(base), async (c) => {
    const limit = limits.signup.take(clientIp(c));
    if (!limit.ok) return sendRateLimited(c, limit.retryAfterSeconds);
    const body = await parseBody(c, SignupRequestSchema);
    if (!body.ok) return body.response;
    const result = await container.auth.signup(body.value);
    if (!result.ok) return sendError(c, result.error);
    setSessionCookie(c, result.value.sessionToken, base);
    if (result.value.user.email) trustDevice(c, result.value.user.email);
    return c.json(AuthResponseSchema.parse({ user: result.value.user, profile: result.value.profile }), 201);
  });

  app.post('/auth/login', sameSiteOnly(base), async (c) => {
    const limit = limits.login.take(clientIp(c));
    if (!limit.ok) return sendRateLimited(c, limit.retryAfterSeconds);
    const body = await parseBody(c, LoginRequestSchema);
    if (!body.ok) return body.response;
    // A browser that signed in to this email before has its own bucket, so
    // strangers filling the shared one cannot lock the owner out.
    const deviceId = getCookie(c, DEVICE_COOKIE);
    const perEmail = devices.isTrusted(deviceId, body.value.email)
      ? limits.loginDevice.take(`${body.value.email}\n${deviceId}`)
      : limits.loginEmail.take(body.value.email);
    if (!perEmail.ok) return sendRateLimited(c, perEmail.retryAfterSeconds);
    const result = await container.auth.login(body.value);
    if (!result.ok) return sendError(c, result.error);
    setSessionCookie(c, result.value.sessionToken, base);
    trustDevice(c, body.value.email);
    return c.json(AuthResponseSchema.parse({ user: result.value.user, profile: result.value.profile }), 200);
  });

  app.post('/auth/logout', sameSiteOnly(base), async (c) => {
    const credential = readCredential(c.req, getCookie(c, SESSION_COOKIE));
    if (credential?.token) await container.auth.logout(credential.token);
    clearSessionCookie(c, base);
    return c.body(null, 204);
  });

  app.get('/auth/me', session, async (c) => {
    const { userId } = c.var.auth;
    const [user, profile] = await Promise.all([container.auth.getUser(userId), container.profile.get(userId)]);
    if (!user.ok) return sendError(c, user.error);
    if (!profile.ok) return sendError(c, profile.error);
    return c.json(AuthResponseSchema.parse({ user: user.value, profile: profile.value }));
  });

  app.get('/profile', session, async (c) => {
    const result = await container.profile.get(c.var.auth.userId);
    if (!result.ok) return sendError(c, result.error);
    return c.json(ProfileResponseSchema.parse({ profile: result.value }));
  });

  app.put('/profile', session, async (c) => {
    const body = await parseBody(c, ProfileUpdateSchema);
    if (!body.ok) return body.response;
    const result = await container.profile.update(c.var.auth.userId, body.value);
    if (!result.ok) return sendError(c, result.error);
    return c.json(ProfileResponseSchema.parse({ profile: result.value }));
  });

  app.get('/tokens', session, async (c) => {
    const result = await container.auth.listTokens(c.var.auth.userId);
    if (!result.ok) return sendError(c, result.error);
    return c.json(TokenListResponseSchema.parse({ tokens: result.value }));
  });

  app.post('/tokens', session, async (c) => {
    const body = await parseBody(c, CreateTokenRequestSchema);
    if (!body.ok) return body.response;
    const result = await container.auth.createToken(c.var.auth.userId, {
      label: body.value.label,
      expiresInMinutes: body.value.expires_in_minutes,
    });
    if (!result.ok) return sendError(c, result.error);
    return c.json(CreateTokenResponseSchema.parse(result.value), 201);
  });

  app.delete('/tokens', session, async (c) => {
    const body = await parseBody(c, RevokeTokenRequestSchema);
    if (!body.ok) return body.response;
    const result = await container.auth.revokeToken(c.var.auth.userId, body.value.id);
    if (!result.ok) return sendError(c, result.error);
    return c.body(null, 204);
  });

  app.delete('/tokens/:id', session, async (c) => {
    const result = await container.auth.revokeToken(c.var.auth.userId, c.req.param('id'));
    if (!result.ok) return sendError(c, result.error);
    return c.body(null, 204);
  });

  return app;
}
