import type { Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { createMiddleware } from 'hono/factory';
import { domainError, type DomainError } from '@twiggy/contracts';
import type { z } from 'zod';
import { sendCode, sendError } from '../../http/errors';
import type { AppEnv } from '../../http/types';

// Small request helpers shared by the auth and eval route modules.

/** Auth bodies are tiny; anything larger is refused before parsing. */
export const MAX_BODY_BYTES = 16 * 1024;

export const limitBody = () =>
  bodyLimit({ maxSize: MAX_BODY_BYTES, onError: (c) => sendCode(c, 'VALIDATION_ERROR', 'Request body is too large.') });

/** Responses that carry credentials or personal data are never cached. */
export const noStore = () =>
  createMiddleware<AppEnv>(async (c, next) => {
    await next();
    c.res.headers.set('Cache-Control', 'no-store');
  });

export function validationError(error: z.ZodError): DomainError {
  const issues = error.issues.slice(0, 10).map((i) => ({ path: i.path.join('.'), message: i.message }));
  const first = issues[0];
  return domainError('VALIDATION_ERROR', first ? `Invalid ${first.path || 'body'}: ${first.message}` : 'Invalid request body.', {
    details: { issues },
  });
}

/** Read a JSON body. An empty body counts as `{}`. Null on malformed JSON. */
export async function readJson(c: Context): Promise<{ ok: true; value: unknown } | { ok: false }> {
  const text = await c.req.text();
  if (!text.trim()) return { ok: true, value: {} };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false };
  }
}

/** Parse a JSON body with a schema, or send the 400 and return null. */
export async function parseBody<S extends z.ZodType>(
  c: Context,
  schema: S,
  prepare: (raw: unknown) => unknown = (raw) => raw,
): Promise<{ ok: true; value: z.output<S> } | { ok: false; response: Response }> {
  const raw = await readJson(c);
  if (!raw.ok) return { ok: false, response: sendCode(c, 'VALIDATION_ERROR', 'Request body must be JSON.') };
  const parsed = schema.safeParse(prepare(raw.value));
  if (!parsed.success) return { ok: false, response: sendError(c, validationError(parsed.error)) };
  return { ok: true, value: parsed.data };
}
