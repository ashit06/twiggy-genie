import { z } from 'zod';

/**
 * Error codes. The first block is LLD 5.1 (tool errors). The second block is
 * used by REST and auth only. Services never throw these: they return
 * `err(...)` inside a Result, so a transaction can commit and still report an
 * error (LLD 6, step 6).
 */
export const TOOL_ERROR_CODES = [
  'DISH_NOT_FOUND',
  'RESTAURANT_NOT_FOUND',
  'ORDER_NOT_FOUND',
  'INVALID_QUANTITY',
  'ALLERGEN_CONFLICT',
  'DIET_CONFLICT',
  'RESTAURANT_CLOSED',
  'CART_RESTAURANT_CONFLICT',
  'OUT_OF_DELIVERY_AREA',
  'CART_EMPTY',
  'CONFIRMATION_REQUIRED',
  'CONFIRMATION_INVALID',
  'CONFIRMATION_EXPIRED',
  'CONFIRMATION_USED',
  'CONFIRMATION_STALE',
  'HIGH_VALUE_CONFIRMATION_REQUIRED',
  'CANNOT_CANCEL',
] as const;

export const APP_ERROR_CODES = [
  /** Request body or query failed schema validation. */
  'VALIDATION_ERROR',
  /** Missing, malformed, expired or revoked token or session. */
  'UNAUTHORIZED',
  /** Login failed. Same error for unknown email and wrong password. */
  'INVALID_CREDENTIALS',
  'EMAIL_TAKEN',
  /** Eval token or profile with a diet we cannot map. Never guessed. */
  'UNKNOWN_DIET',
  'UNKNOWN_CITY',
  'TOKEN_NOT_FOUND',
  'RATE_LIMITED',
  /** Eval token endpoint switched off by EVAL_TOKEN_ENABLED=false. */
  'FEATURE_DISABLED',
  'NOT_FOUND',
  'NOT_IMPLEMENTED',
  'LLM_UNAVAILABLE',
  'INTERNAL',
] as const;

export const ERROR_CODES = [...TOOL_ERROR_CODES, ...APP_ERROR_CODES] as const;
export const ErrorCodeSchema = z.enum(ERROR_CODES);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;
export type ToolErrorCode = (typeof TOOL_ERROR_CODES)[number];

/** A business failure. Plain data, so it serialises unchanged into tool results and REST bodies. */
export const DomainErrorSchema = z.object({
  code: ErrorCodeSchema,
  message: z.string(),
  details: z.record(z.string(), z.unknown()).default({}),
  next_step: z.string().nullable().default(null),
});
export type DomainError = z.infer<typeof DomainErrorSchema>;

/** Wire shape of every error, in tool results (`isError: true`) and REST bodies: LLD 5.1. */
export const ErrorBodySchema = z.object({ error: DomainErrorSchema });
export type ErrorBody = z.infer<typeof ErrorBodySchema>;

export type Ok<T> = { ok: true; value: T };
export type Err<E = DomainError> = { ok: false; error: E };
export type Result<T, E = DomainError> = Ok<T> | Err<E>;

export const ok = <T>(value: T): Ok<T> => ({ ok: true, value });
export const okVoid = (): Ok<void> => ({ ok: true, value: undefined });

export function domainError(
  code: ErrorCode,
  message: string,
  extra: { details?: Record<string, unknown>; next_step?: string | null } = {},
): DomainError {
  return { code, message, details: extra.details ?? {}, next_step: extra.next_step ?? null };
}

export function err(
  code: ErrorCode,
  message: string,
  extra?: { details?: Record<string, unknown>; next_step?: string | null },
): Err<DomainError> {
  return { ok: false, error: domainError(code, message, extra) };
}

export const errorBody = (error: DomainError): ErrorBody => ({ error });

export function isDomainError(value: unknown): value is DomainError {
  return DomainErrorSchema.safeParse(value).success;
}

/** Unwrap a Result, throwing on failure. For tests and scripts only. */
export function unwrap<T>(result: Result<T>): T {
  if (result.ok) return result.value;
  throw new Error(`${result.error.code}: ${result.error.message}`);
}

/** HTTP status for each code, so every REST lane maps errors the same way. */
export const HTTP_STATUS: Record<ErrorCode, number> = {
  DISH_NOT_FOUND: 404,
  RESTAURANT_NOT_FOUND: 404,
  ORDER_NOT_FOUND: 404,
  INVALID_QUANTITY: 400,
  ALLERGEN_CONFLICT: 409,
  DIET_CONFLICT: 409,
  RESTAURANT_CLOSED: 409,
  CART_RESTAURANT_CONFLICT: 409,
  OUT_OF_DELIVERY_AREA: 409,
  CART_EMPTY: 409,
  CONFIRMATION_REQUIRED: 400,
  CONFIRMATION_INVALID: 404,
  CONFIRMATION_EXPIRED: 410,
  CONFIRMATION_USED: 409,
  CONFIRMATION_STALE: 409,
  HIGH_VALUE_CONFIRMATION_REQUIRED: 409,
  CANNOT_CANCEL: 409,
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  INVALID_CREDENTIALS: 401,
  EMAIL_TAKEN: 409,
  UNKNOWN_DIET: 400,
  UNKNOWN_CITY: 400,
  TOKEN_NOT_FOUND: 404,
  RATE_LIMITED: 429,
  FEATURE_DISABLED: 404,
  NOT_FOUND: 404,
  NOT_IMPLEMENTED: 501,
  LLM_UNAVAILABLE: 503,
  INTERNAL: 500,
};

/** Non-blocking notes attached to successful results. */
export const WARNING_CODES = [
  /** Dish is in another city than the delivery address. Warning at add, error at preview and place. */
  'OUT_OF_DELIVERY_AREA',
  /** A custom allergen (e.g. "fish") was checked by dish name only; the dataset cannot prove absence. */
  'ALLERGEN_NOT_VERIFIABLE',
  /** Total is above the profile budget. Warns, never blocks. */
  'BUDGET_EXCEEDED',
  /** A search constraint was relaxed to find results (e.g. spice 4 -> 3). */
  'CONSTRAINT_RELAXED',
  /** An argument the tool does not take was ignored (Phase 3, additive). */
  'ARGUMENT_IGNORED',
  /** Part or all of a text query could not be read (e.g. emoji, an unknown script). */
  'QUERY_NOT_UNDERSTOOD',
  /** A cart line the current profile no longer allows; preview_order will refuse it. */
  'CART_ITEM_BLOCKED',
] as const;
export const WarningCodeSchema = z.enum(WARNING_CODES);
export type WarningCode = z.infer<typeof WarningCodeSchema>;

export const WarningSchema = z.object({
  code: WarningCodeSchema,
  message: z.string(),
  details: z.record(z.string(), z.unknown()).default({}),
});
export type Warning = z.infer<typeof WarningSchema>;

export function warning(code: WarningCode, message: string, details: Record<string, unknown> = {}): Warning {
  return { code, message, details };
}
