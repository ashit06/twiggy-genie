import { Hono } from 'hono';
import { EvalTokenRequestSchema, EvalTokenResponseSchema } from '@twiggy/contracts';
import type { Container } from '../../container';
import { sendCode, sendError } from '../../http/errors';
import type { AppEnv } from '../../http/types';
import { limitBody, noStore, parseBody } from '../auth/http';
import { clientIp, RATE_LIMITS, RateLimiter, sendRateLimited } from '../auth/rate-limit';

// Owner: lane A. Mounted at /api. POST /eval/token (LLD 4.1): public by
// contract, rate limited per IP, switched off with EVAL_TOKEN_ENABLED=false.
// Each call creates a new, empty user and answers 200 {"token": "twg_..."}.

/**
 * Forgiving input for graders' scripts: an allergen list sent as one comma
 * string, a budget sent as a numeric string, and empty strings for "not set".
 * Diet is never guessed: the service maps known aliases only.
 */
export function prepareEvalBody(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw;
  const body: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  if (typeof body.allergens === 'string') {
    body.allergens = body.allergens
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  if (typeof body.budget === 'string') {
    const t = body.budget.trim();
    body.budget = t === '' || t.toLowerCase() === 'null' ? null : /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : body.budget;
  }
  if (typeof body.city === 'string' && body.city.trim() === '') body.city = null;
  return body;
}

export function evalRoutes(container: Container) {
  const app = new Hono<AppEnv>();
  const limiter = new RateLimiter(RATE_LIMITS.evalToken, container.clock);

  app.use('*', noStore());
  app.use('*', limitBody());

  app.post('/eval/token', async (c) => {
    if (!container.config.evalTokenEnabled) return sendCode(c, 'FEATURE_DISABLED', 'Eval tokens are switched off on this server.');
    const limit = limiter.take(clientIp(c));
    if (!limit.ok) return sendRateLimited(c, limit.retryAfterSeconds);
    const body = await parseBody(c, EvalTokenRequestSchema, prepareEvalBody);
    if (!body.ok) return body.response;
    const result = await container.auth.createEvalToken(body.value);
    if (!result.ok) return sendError(c, result.error);
    return c.json(EvalTokenResponseSchema.parse({ token: result.value.token }), 200);
  });

  return app;
}
