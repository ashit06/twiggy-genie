import { z } from 'zod';
import { OrderStatusSchema } from './enums';
import { CartSchema, IsoDateTimeSchema, OrderSchema } from './entities';
import { ErrorCodeSchema } from './errors';
import { PreviewOrderOutputSchema } from './tools';

// Chat stream events (LLD 8.5). POST /api/chat and /api/chat/confirm respond
// with `application/x-ndjson`: one ChatStreamEvent JSON object per line.
// The first event is always `start`, the last is `done` (or `error` then `done`).

export const CHAT_STREAM_CONTENT_TYPE = 'application/x-ndjson';

export const StartEventSchema = z.object({
  type: z.literal('start'),
  conversation_id: z.string(),
  message_id: z.string(),
});

export const TextDeltaEventSchema = z.object({ type: z.literal('text-delta'), delta: z.string() });

export const ToolStartEventSchema = z.object({
  type: z.literal('tool-start'),
  call_id: z.string(),
  name: z.string(),
  args: z.record(z.string(), z.unknown()),
});

/** Max restaurants listed on one tool-end event. */
export const TRACE_RESTAURANTS_MAX = 10;

/**
 * A restaurant a search or menu call returned, for the trace (LLD 9: flagged
 * restaurants show "Description hidden"). Strict: no description text, raw or
 * safe, can ride along.
 */
export const TraceRestaurantSchema = z
  .object({ id: z.string(), name: z.string(), is_open: z.boolean(), description_flagged: z.boolean() })
  .strict();
export type TraceRestaurant = z.infer<typeof TraceRestaurantSchema>;

export const ToolEndEventSchema = z.object({
  type: z.literal('tool-end'),
  call_id: z.string(),
  name: z.string(),
  ok: z.boolean(),
  ms: z.number(),
  /** Short human text for the trace, e.g. "3 restaurants" or "Blocked: contains peanut". */
  summary: z.string(),
  error_code: ErrorCodeSchema.nullable(),
  /** Optional: restaurants returned by search_restaurants or get_menu, at most 10. */
  restaurants: z.array(TraceRestaurantSchema).max(TRACE_RESTAURANTS_MAX).optional(),
});

export const CartEventSchema = z.object({ type: z.literal('cart'), cart: CartSchema });

export const PreviewEventSchema = z.object({
  type: z.literal('preview'),
  /** 'second' is the distinct card for totals above 2000, after the first yes. */
  stage: z.enum(['first', 'second']),
  preview: PreviewOrderOutputSchema,
});

export const OrderStatusStreamEventSchema = z.object({
  type: z.literal('order-status'),
  order_id: z.string(),
  status: OrderStatusSchema,
  at: IsoDateTimeSchema,
  /** Present when the order was just placed or cancelled. */
  order: OrderSchema.nullable(),
});

export const UsageEventSchema = z.object({
  type: z.literal('usage'),
  tokens: z.object({ input: z.number().int(), output: z.number().int(), total: z.number().int() }),
  /** USD, null when the provider gives no price. */
  cost: z.number().nullable(),
  ms: z.number(),
  model: z.string(),
});

export const ErrorEventSchema = z.object({
  type: z.literal('error'),
  code: ErrorCodeSchema,
  message: z.string(),
  retryable: z.boolean(),
});

export const DoneEventSchema = z.object({
  type: z.literal('done'),
  conversation_id: z.string(),
  message_id: z.string(),
});

export const ChatStreamEventSchema = z.discriminatedUnion('type', [
  StartEventSchema,
  TextDeltaEventSchema,
  ToolStartEventSchema,
  ToolEndEventSchema,
  CartEventSchema,
  PreviewEventSchema,
  OrderStatusStreamEventSchema,
  UsageEventSchema,
  ErrorEventSchema,
  DoneEventSchema,
]);
export type ChatStreamEvent = z.infer<typeof ChatStreamEventSchema>;
export type ChatStreamEventType = ChatStreamEvent['type'];

/** Encode one event as an NDJSON line. */
export const encodeChatEvent = (event: ChatStreamEvent): string => `${JSON.stringify(event)}\n`;

/** Agent state stored in conversations.state (LLD 8.1). */
export const AgentStateSchema = z.object({
  constraints: z.object({
    maxTotal: z.number().optional(),
    maxEta: z.number().optional(),
    minSpice: z.number().optional(),
    maxSpice: z.number().optional(),
    cuisine: z.string().optional(),
    extraAllergens: z.array(z.string()).default([]),
    stricterDiet: z.enum(['veg', 'jain', 'eggetarian']).optional(),
  }),
  pending: z
    .object({
      confirmationId: z.string(),
      stage: z.enum(['first', 'second']),
      shownInMessageId: z.string(),
    })
    .nullable(),
  lastAskedTurn: z.number().int().nullable(),
  language: z.enum(['en', 'hinglish']),
});
export type AgentState = z.infer<typeof AgentStateSchema>;

export const initialAgentState = (): AgentState => ({
  constraints: { extraAllergens: [] },
  pending: null,
  lastAskedTurn: null,
  language: 'en',
});
