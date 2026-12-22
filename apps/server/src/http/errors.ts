import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import { HTTP_STATUS, domainError, errorBody, type DomainError, type ErrorCode } from '@twiggy/contracts';

/** Send a DomainError with the status from HTTP_STATUS. */
export function sendError(c: Context, error: DomainError) {
  return c.json(errorBody(error), HTTP_STATUS[error.code] as ContentfulStatusCode);
}

export function sendCode(c: Context, code: ErrorCode, message: string) {
  return sendError(c, domainError(code, message));
}

/** Placeholder response for route modules a lane has not built yet. */
export function notImplemented(c: Context, lane: string) {
  return sendCode(c, 'NOT_IMPLEMENTED', `Not implemented yet (${lane}).`);
}
