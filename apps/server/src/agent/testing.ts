import { Hono } from 'hono';
import { APICallError } from 'ai';
import { MockLanguageModelV4 } from 'ai/test';
import { ChatStreamEventSchema, FakeClock, SequentialIds, unwrap, type ChatStreamEvent } from '@twiggy/contracts';
import type { DbHandle } from '@twiggy/db';
import { testConfig, type AppConfig } from '../config';
import { createContainer, type Container } from '../container';
import type { AppEnv } from '../http/types';
import { chatRoutes } from '../routes/chat';
import { createGenie, type Genie, type GenieDeps } from './index';
import { parseIntentRules } from './intent';
import { readPrompt, type ToolStep, type V4CallOptions, type V4StreamPart } from './mock-model';
import { parseTurnContext, type TurnContext } from './prompt';
import type { ResolvedModel } from './providers';

// Test helpers for the agent module: a scripted fake model (AI SDK MockLanguageModelV4)
// and a chat app over the in-memory fakes. Imported by tests only.

export type ScriptStep =
  | { tool: string; args?: Record<string, unknown> }
  /** `breakOff`: the stream fails with this error after the text. */
  | { text: string; breakOff?: unknown }
  /** The call is accepted and then nothing ever arrives. */
  | { hang: true }
  | { error: string }
  /** The call fails before any output, as an HTTP error does (e.g. quota429()). */
  | { fail: unknown };

export type ScriptFn = (view: { steps: ToolStep[]; last: ToolStep | null; ctx: TurnContext | null; options: V4CallOptions }) => ScriptStep;

const usage = { inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 5, text: 5, reasoning: undefined } };

/**
 * A model that plays back `script` one model call at a time (across turns).
 * Structured-output calls (intent extraction) are answered from the rule
 * parser unless `extraction` is given. `fallbackStep` answers once the script
 * runs out.
 */
export function scriptedModel(script: (ScriptStep | ScriptFn)[], opts: { extraction?: (text: string) => unknown; fallbackStep?: ScriptStep } = {}) {
  let i = 0;
  let callNo = 0;
  const extract = (options: V4CallOptions) => {
    const view = readPrompt(options);
    const m = /<message>\n?([\s\S]*?)\n?<\/message>/.exec(view.lastUser);
    const text = m?.[1] ?? view.lastUser;
    return JSON.stringify(opts.extraction ? opts.extraction(text) : parseIntentRules(text));
  };
  const model = new MockLanguageModelV4({
    provider: 'scripted',
    modelId: 'scripted',
    // Intent extraction uses generateText (doGenerate): answered from `extraction` or the rule parser.
    doGenerate: async (options) => {
      if (options.responseFormat?.type !== 'json') throw new Error('scriptedModel: only structured extraction is generated');
      const text = extract(options as V4CallOptions);
      return { content: [{ type: 'text', text }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] };
    },
    doStream: async (options) => {
      const view = readPrompt(options as V4CallOptions);
      let step: ScriptStep;
      if (options.responseFormat?.type === 'json') {
        step = { text: extract(options as V4CallOptions) };
      } else {
        const next = script[i++];
        const s = next ?? opts.fallbackStep ?? { text: 'Done.' };
        step = typeof s === 'function' ? s({ steps: view.steps, last: view.steps[view.steps.length - 1] ?? null, ctx: parseTurnContext(view.system), options: options as V4CallOptions }) : s;
      }
      if ('hang' in step) {
        return { stream: new ReadableStream<V4StreamPart>({ start: (c) => c.enqueue({ type: 'stream-start', warnings: [] }) }) };
      }
      if ('fail' in step) throw step.fail;
      const parts: V4StreamPart[] = [{ type: 'stream-start', warnings: [] }];
      if ('error' in step) {
        parts.push({ type: 'error', error: new Error(step.error) });
      } else if ('tool' in step) {
        parts.push({ type: 'tool-call', toolCallId: `sc_${++callNo}`, toolName: step.tool, input: JSON.stringify(step.args ?? {}) });
        parts.push({ type: 'finish', usage, finishReason: { unified: 'tool-calls', raw: 'tool_calls' } });
      } else {
        parts.push({ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: step.text }, { type: 'text-end', id: 't' });
        if (step.breakOff) parts.push({ type: 'error', error: step.breakOff });
        else parts.push({ type: 'finish', usage, finishReason: { unified: 'stop', raw: 'stop' } });
      }
      return {
        stream: new ReadableStream<V4StreamPart>({
          start(c) {
            for (const p of parts) c.enqueue(p);
            c.close();
          },
        }),
      };
    },
  });
  return { model, consumed: () => i };
}

export function resolved(model: ResolvedModel['model'], label = 'scripted'): ResolvedModel {
  return { provider: 'mock', label, model };
}

export function makeContainer(config: Partial<AppConfig> = {}, start = '2026-06-01T06:30:00.000Z'): Container {
  return createContainer({ config: testConfig(config), db: {} as DbHandle, clock: new FakeClock(start), ids: new SequentialIds() });
}

export function chatApp(container: Container, overrides: Partial<GenieDeps> = {}): { app: Hono<AppEnv>; genie: Genie } {
  const genie = createGenie(container, { log: () => {}, ...overrides });
  const app = new Hono<AppEnv>();
  app.route('/api', chatRoutes(container, genie));
  return { app, genie };
}

export async function signup(container: Container, body: { diet: string; allergens?: string[]; city?: string; budget?: number | null; email?: string }) {
  const n = Math.random().toString(36).slice(2, 8);
  const r = unwrap(
    await container.auth.signup({ email: body.email ?? `u${n}@example.com`, password: 'password123', diet: body.diet, allergens: body.allergens ?? [], city: body.city, budget: body.budget }),
  );
  return { userId: r.user.id, cookie: `twg_session=${r.sessionToken}` };
}

export interface TurnResult {
  status: number;
  events: ChatStreamEvent[];
  text: string;
  conversationId: string;
  body: unknown;
}

export async function post(app: Hono<AppEnv>, path: string, cookie: string, body: unknown): Promise<TurnResult> {
  const res = await app.request(path, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
  const raw = await res.text();
  if (!res.headers.get('content-type')?.includes('ndjson')) {
    return { status: res.status, events: [], text: '', conversationId: '', body: raw ? JSON.parse(raw) : null };
  }
  const events = raw
    .split('\n')
    .filter(Boolean)
    .map((l) => ChatStreamEventSchema.parse(JSON.parse(l)));
  const start = events[0];
  return {
    status: res.status,
    events,
    text: events.flatMap((e) => (e.type === 'text-delta' ? [e.delta] : [])).join(''),
    conversationId: start && start.type === 'start' ? start.conversation_id : '',
    body: null,
  };
}

export const chat = (app: Hono<AppEnv>, cookie: string, message: string, conversationId?: string) =>
  post(app, '/api/chat', cookie, conversationId ? { message, conversation_id: conversationId } : { message });

export const confirm = (app: Hono<AppEnv>, cookie: string, conversationId: string, confirmationId: string, stage?: 'first' | 'second') =>
  post(app, '/api/chat/confirm', cookie, { conversation_id: conversationId, confirmation_id: confirmationId, ...(stage ? { stage } : {}) });

export function eventsOf<T extends ChatStreamEvent['type']>(r: TurnResult, type: T): Extract<ChatStreamEvent, { type: T }>[] {
  return r.events.filter((e): e is Extract<ChatStreamEvent, { type: T }> => e.type === type);
}

/** A Google 429 error body (QuotaFailure and RetryInfo), as the Gemini API sends it. */
export function googleBody(delay: string | null = '25s', quotaId = 'GenerateRequestsPerMinutePerProjectPerModel-FreeTier') {
  return {
    error: {
      code: 429,
      message: 'You exceeded your current quota, please check your plan and billing details.',
      status: 'RESOURCE_EXHAUSTED',
      details: [
        { '@type': 'type.googleapis.com/google.rpc.QuotaFailure', violations: [{ quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests', quotaId, quotaValue: '15' }] },
        ...(delay ? [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: delay }] : []),
      ],
    },
  };
}

/** A 429 as the AI SDK raises it for Google: the request body (the prompt) rides along. */
export function quota429(delay: string | null = '25s', quotaId?: string) {
  const body = googleBody(delay, quotaId);
  return new APICallError({
    message: body.error.message,
    url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-x:streamGenerateContent?alt=sse',
    requestBodyValues: { contents: [{ role: 'user', parts: [{ text: 'SECRET USER PROMPT: I am allergic to peanuts' }] }] },
    statusCode: 429,
    responseHeaders: { 'content-type': 'application/json' },
    responseBody: JSON.stringify(body),
    data: body,
  });
}
