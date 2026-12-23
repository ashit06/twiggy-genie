import { Hono } from 'hono';
import type { Container } from '../container';
import type { AppEnv } from '../http/types';
import { createMcpApp } from '../mcp';
import { Genie, type GenieDeps } from './genie';
import { httpMcpConnector, type McpConnector } from './mcp-client';
import { parsePrice, parseResilience, resolveModels } from './providers';
import { DbConversationStore, MemoryConversationStore, type ConversationStore } from './store';

// Owner: lane E. Genie agent: MCP client to our own /mcp, turn algorithm
// (LLD 8.2), classifyConsent, decideAskOrAct, providers from env.

export { Genie } from './genie';
export type { Emit, GenieDeps, TurnMemo, TurnOptions, TurnUser } from './genie';
export { MODEL_WAIT_STEP } from './genie';
export { ModelRouter, ModelBusyError } from './resilient-model';
export { classifyConsent } from './consent';
export { decideAskOrAct } from './decide';
export { parseIntentRules } from './intent';
export { createMockModel, MOCK_MODEL_ID } from './mock-model';
export { resolveModel, resolveModels, parseResilience, PROVIDERS } from './providers';
export { DbConversationStore, MemoryConversationStore } from './store';

/**
 * The /mcp handler, called in-process through its fetch: the same bearer
 * gate and MCP protocol an outside client uses, without a network hop.
 */
export function inProcessMcpConnector(container: Container): McpConnector {
  const app = new Hono<AppEnv>();
  app.route('/mcp', createMcpApp({ services: container, ids: container.ids }));
  return httpMcpConnector({
    url: 'http://genie.internal/mcp',
    fetch: (input, init) => Promise.resolve(app.fetch(new Request(input, init))),
  });
}

export interface AgentEnv {
  LLM_BASE_URL?: string;
  LLM_FALLBACK_BASE_URL?: string;
  LLM_PRICE_PER_MTOK?: string;
  /** Client-side pacing: requests per minute per model. Unset or 0 = off. */
  LLM_MAX_RPM?: string;
  /** Longest total wait in one turn for a rate-limited model, in seconds. Default 45. */
  LLM_MAX_WAIT_SECONDS?: string;
}

/** Conversations live in Postgres with the real services; with the in-memory fakes (no users rows in the database) they live in memory. */
export function conversationStoreFor(container: Container): ConversationStore {
  return container.mode === 'real'
    ? new DbConversationStore({ db: container.db.db, clock: container.clock, ids: container.ids })
    : new MemoryConversationStore({ clock: container.clock, ids: container.ids });
}

export function createGenie(container: Container, overrides: Partial<GenieDeps> = {}, env: AgentEnv = process.env): Genie {
  const str = (v: string | undefined) => (v && v.trim() ? v.trim() : null);
  return new Genie({
    connector: inProcessMcpConnector(container),
    auth: container.auth,
    orders: container.orders,
    catalog: container.catalog,
    guardrails: container.guardrails,
    groups: container.groups ?? null,
    store: conversationStoreFor(container),
    models: resolveModels(container.config.llm, container.config.llmFallback, {
      baseUrl: str(env.LLM_BASE_URL),
      fallbackBaseUrl: str(env.LLM_FALLBACK_BASE_URL),
    }),
    clock: container.clock,
    ids: container.ids,
    price: parsePrice(env.LLM_PRICE_PER_MTOK),
    resilience: parseResilience(env),
    log: (message, details) => console.error(`[genie] ${message}`, details ?? {}),
    ...overrides,
  });
}
