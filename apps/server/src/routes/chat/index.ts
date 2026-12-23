import { Hono, type Context } from 'hono';
import {
  CHAT_STREAM_CONTENT_TYPE,
  ChatConfirmRequestSchema,
  ChatRequestSchema,
  domainError,
  encodeChatEvent,
  type ChatStreamEvent,
} from '@twiggy/contracts';
import type { Container } from '../../container';
import { sendCode, sendError } from '../../http/errors';
import type { AppEnv } from '../../http/types';
import { createGenie, type Emit, type Genie } from '../../agent';
import { requireAuth } from '../auth/middleware';

// Owner: lane E (eval bearer tokens: integrator). Mounted at /api. POST /chat and POST /chat/confirm stream
// NDJSON ChatStreamEvents (LLD 8.5): `start` first, `done` last. The user is
// always the session's user; another user's conversation id is a 404.

async function readJson(c: Context<AppEnv>): Promise<unknown> {
  try {
    return await c.req.json();
  } catch {
    return undefined;
  }
}

function streamTurn(run: (emit: Emit) => Promise<void>, conversationId: string): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      let started = false;
      let done = false;
      let open = true;
      const emit: Emit = (event: ChatStreamEvent) => {
        if (event.type === 'start') started = true;
        if (event.type === 'done') done = true;
        if (!open) return;
        try {
          controller.enqueue(encoder.encode(encodeChatEvent(event)));
        } catch {
          open = false; // the client went away; the turn still finishes and is stored
        }
      };
      try {
        await run(emit);
      } catch (error) {
        // Class only: a driver message can carry query parameters, i.e. user data.
        console.error('[chat] turn crashed', error instanceof Error ? error.constructor.name || error.name : typeof error);
        if (!started) emit({ type: 'start', conversation_id: conversationId, message_id: 'msg_error' });
        if (!done) {
          emit({ type: 'error', code: 'INTERNAL', message: 'Something went wrong on our side. Your cart is kept; please try again.', retryable: true });
          emit({ type: 'done', conversation_id: conversationId, message_id: 'msg_error' });
        }
      }
      if (open) controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'Content-Type': CHAT_STREAM_CONTENT_TYPE, 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' },
  });
}

/** Token kinds accepted by /api/chat and /api/chat/confirm. */
export const CHAT_TOKEN_KINDS = ['session', 'eval'] as const;

export function chatRoutes(container: Container, genie: Genie = createGenie(container)) {
  const app = new Hono<AppEnv>();
  // A browser session (cookie or bearer), or an eval token as a bearer: the
  // eval runner drives Genie over HTTP with /api/eval/token users. The cookie
  // still only ever carries a session token (requireAuth); MCP and internal
  // tokens are refused here.
  const chatAuth = requireAuth(container, CHAT_TOKEN_KINDS);
  app.use('/chat', chatAuth);
  app.use('/chat/*', chatAuth);

  app.post('/chat', async (c) => {
    const parsed = ChatRequestSchema.safeParse(await readJson(c));
    if (!parsed.success) {
      return sendError(c, domainError('VALIDATION_ERROR', 'Send {"message": "...", "conversation_id"?: "..."} with a message of 1 to 4000 characters.'));
    }
    const auth = c.var.auth;
    const conversation = await genie.startConversation(auth.userId, parsed.data.conversation_id);
    if (!conversation) return sendCode(c, 'NOT_FOUND', 'No such conversation.');
    const user = { userId: auth.userId, isEval: auth.isEval };
    return streamTurn((emit) => genie.chat(user, conversation.id, parsed.data.message, emit), conversation.id);
  });

  app.post('/chat/confirm', async (c) => {
    const parsed = ChatConfirmRequestSchema.safeParse(await readJson(c));
    if (!parsed.success) return sendError(c, domainError('VALIDATION_ERROR', 'Send {"conversation_id": "...", "confirmation_id": "..."}.'));
    const auth = c.var.auth;
    const conversation = await genie.startConversation(auth.userId, parsed.data.conversation_id);
    if (!conversation) return sendCode(c, 'NOT_FOUND', 'No such conversation.');
    const user = { userId: auth.userId, isEval: auth.isEval };
    return streamTurn((emit) => genie.confirm(user, conversation.id, parsed.data.confirmation_id, emit), conversation.id);
  });

  return app;
}
