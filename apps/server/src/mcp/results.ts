import { z } from 'zod';
import {
  TOOLS,
  domainError,
  type DomainError,
  type ErrorCode,
  type IdGenerator,
  type Result,
  type ToolName,
  type ToolOutput,
} from '@twiggy/contracts';

// Turning service Results into MCP tool results (LLD 5). No business rules
// live here: the services decide; this file only formats their answers.

/** MCP CallToolResult shape we produce. Kept local so both SDK eras accept it. */
export interface ToolSuccess<N extends ToolName> {
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  structuredContent: ToolOutput<N>;
}

export interface ToolFailure {
  [key: string]: unknown;
  content: { type: 'text'; text: string }[];
  isError: true;
}

/**
 * What an outside model should do after each common error, used only when the
 * service did not give its own `next_step`. Wording, not policy: the service
 * has already decided the outcome.
 */
export const DEFAULT_NEXT_STEP: Partial<Record<ErrorCode, string>> = {
  DISH_NOT_FOUND: 'Call get_menu or search_restaurants to find a valid dish id. Never guess ids.',
  RESTAURANT_NOT_FOUND: 'Call search_restaurants to find a valid restaurant id.',
  ORDER_NOT_FOUND: 'Call track_order without order_id to get the latest order, or ask the user which order.',
  INVALID_QUANTITY: 'Use a whole number from 1 to 50 (0 to 50 in update_cart, where 0 removes the line).',
  ALLERGEN_CONFLICT:
    'Do not add this dish. Tell the user it contains their allergen and offer a safe dish from get_menu (orderable: true).',
  DIET_CONFLICT:
    "Do not add this dish. It does not fit the user's diet; offer a dish that does. Never ask the user to change their diet.",
  RESTAURANT_CLOSED: 'Tell the user it is closed and suggest an open restaurant from search_restaurants.',
  CART_RESTAURANT_CONFLICT:
    'The cart holds dishes from another restaurant. Ask the user whether to empty it; only if they agree, call add_to_cart again with replace_cart: true.',
  OUT_OF_DELIVERY_AREA: "Choose a restaurant in the user's city (search_restaurants only lists those).",
  CART_EMPTY: 'Add a dish with add_to_cart, then call preview_order.',
  CONFIRMATION_REQUIRED: 'Call preview_order, show the preview to the user, and wait for an explicit yes.',
  CONFIRMATION_INVALID: 'Call preview_order again, show the new preview, and wait for the user to agree.',
  CONFIRMATION_EXPIRED: 'Call preview_order again, show the new preview, and wait for the user to agree.',
  CONFIRMATION_USED:
    'This preview already placed an order. Call track_order to show it; do not place it again unless the user asks for a new order.',
  CONFIRMATION_STALE:
    'The cart or address changed after the preview. Call preview_order again and show the new preview before asking again.',
  HIGH_VALUE_CONFIRMATION_REQUIRED:
    'Tell the user the total is above ₹2,000 and ask them to confirm again. Only after a second explicit yes, call place_order with the same confirmation_id and confirm_high_value: true.',
  CANNOT_CANCEL: 'The kitchen has started. Tell the user it can no longer be cancelled and offer track_order.',
  UNAUTHORIZED: 'The access token is missing, expired or revoked. Ask the user for a new token.',
  INTERNAL: 'Try the call once more. If it fails again, tell the user something went wrong on our side.',
};

const textOf = (value: unknown) => JSON.stringify(value);

export function errorResult(error: DomainError): ToolFailure {
  const withHint: DomainError = { ...error, next_step: error.next_step ?? DEFAULT_NEXT_STEP[error.code] ?? null };
  return { isError: true, content: [{ type: 'text', text: textOf({ error: withHint }) }] };
}

/** Parse through the published output schema (strips anything extra), and echo it as text for older clients. */
export function successResult<N extends ToolName>(name: N, value: unknown): ToolSuccess<N> {
  const parsed = (TOOLS[name].output as z.ZodType).parse(value) as ToolOutput<N>;
  return { content: [{ type: 'text', text: textOf(parsed) }], structuredContent: parsed };
}

export interface ToolLogger {
  error(message: string, details: Record<string, unknown>): void;
}

export const consoleToolLogger: ToolLogger = {
  error: (message, details) => console.error(`[mcp] ${message}`, details),
};

/**
 * Describe an unexpected exception for the server log without echoing values:
 * a ZodError lists only paths and codes, so no dataset text ends up in logs.
 */
export function describeFailure(error: unknown): Record<string, unknown> {
  if (error instanceof z.ZodError) {
    return { kind: 'output_contract', issues: error.issues.slice(0, 10).map((i) => ({ path: i.path.join('.'), code: i.code })) };
  }
  if (error instanceof Error) return { kind: error.name, message: error.message.slice(0, 300) };
  return { kind: typeof error };
}

/**
 * Run one service call and turn it into a tool result. Business failures
 * become isError results with the service's error; anything thrown (including
 * an output that breaks the contract) becomes a clean INTERNAL error with a
 * reference id and nothing internal.
 */
export async function runTool<N extends ToolName>(
  name: N,
  call: () => Promise<Result<unknown>>,
  deps: { ids: IdGenerator; logger: ToolLogger },
): Promise<ToolSuccess<N> | ToolFailure> {
  try {
    const result = await call();
    if (!result.ok) return errorResult(result.error);
    return successResult(name, result.value);
  } catch (error) {
    const reference = deps.ids.id('call');
    deps.logger.error(`tool ${name} failed`, { reference, ...describeFailure(error) });
    return errorResult(
      domainError('INTERNAL', 'Something went wrong on our side. Check view_cart or track_order before repeating a change.', {
        details: { reference },
      }),
    );
  }
}
