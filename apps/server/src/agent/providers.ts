import type { LanguageModel } from 'ai';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createGoogle } from '@ai-sdk/google';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import type { LlmConfig } from '../config';
import { createMockModel, MOCK_MODEL_ID } from './mock-model';

// Provider choice from env (LLD 10). The model id is always configuration:
// we never hard-code one. Suggested values (checked against the model ids
// listed in the installed provider packages, December 2026) are in
// docs/handoffs/E.md and the README.
//
// LLM_PROVIDER=mock is a small deterministic rule-based model for local demos
// and browser tests. It is never chosen silently: with no provider configured
// chat answers LLM_UNAVAILABLE.

export const PROVIDERS = ['google', 'anthropic', 'openrouter', 'openai-compatible', 'mock'] as const;
export type ProviderName = (typeof PROVIDERS)[number];

export interface ResolvedModel {
  provider: ProviderName;
  /** What usage.model reports, e.g. "google:gemini-3.5-flash" or "mock". */
  label: string;
  model: Exclude<LanguageModel, string>;
}

export type ModelResolution = { ok: true; value: ResolvedModel } | { ok: false; reason: string };

export interface ProviderEnv {
  /** Base URL for openai-compatible (LLM_BASE_URL / LLM_FALLBACK_BASE_URL). */
  baseUrl: string | null;
}

export function resolveModel(cfg: LlmConfig, env: ProviderEnv): ModelResolution {
  const provider = cfg.provider?.trim().toLowerCase() ?? null;
  if (!provider) return { ok: false, reason: 'No LLM provider is configured (LLM_PROVIDER).' };
  if (!(PROVIDERS as readonly string[]).includes(provider)) {
    return { ok: false, reason: `Unknown LLM_PROVIDER "${provider}". Use one of: ${PROVIDERS.join(', ')}.` };
  }
  const p = provider as ProviderName;
  if (p === 'mock') return { ok: true, value: { provider: 'mock', label: MOCK_MODEL_ID, model: createMockModel() } };
  const modelId = cfg.model?.trim();
  if (!modelId) return { ok: false, reason: `LLM_MODEL is not set for provider ${p}.` };
  const apiKey = cfg.apiKey ?? undefined;
  if (!apiKey && p !== 'openai-compatible') return { ok: false, reason: `No API key for provider ${p} (LLM_API_KEY).` };
  const label = `${p}:${modelId}`;
  switch (p) {
    case 'google':
      return { ok: true, value: { provider: p, label, model: createGoogle({ apiKey })(modelId) } };
    case 'anthropic':
      return { ok: true, value: { provider: p, label, model: createAnthropic({ apiKey })(modelId) } };
    case 'openrouter':
      return {
        ok: true,
        value: { provider: p, label, model: createOpenRouter({ apiKey })(modelId, { usage: { include: true } }) as Exclude<LanguageModel, string> },
      };
    case 'openai-compatible': {
      if (!env.baseUrl) return { ok: false, reason: 'LLM_BASE_URL is required for the openai-compatible provider.' };
      const provider = createOpenAICompatible({ name: 'openai-compatible', baseURL: env.baseUrl, apiKey, includeUsage: true });
      return { ok: true, value: { provider: p, label, model: provider(modelId) } };
    }
  }
}

export interface ModelChain {
  primary: ModelResolution;
  fallback: ResolvedModel | null;
}

/**
 * Primary from LLM_*, fallback from LLM_FALLBACK_*. The fallback takes any
 * model call the primary cannot serve (rate limited, overloaded, or failed
 * before producing output); see resilient-model.ts.
 *
 * When the fallback uses the same provider as the primary, a missing
 * LLM_FALLBACK_API_KEY (and LLM_FALLBACK_BASE_URL) defaults to the primary's:
 * Google counts quota per model, so a second Gemini model on the same key has
 * its own allowance.
 */
export function resolveModels(primary: LlmConfig, fallback: LlmConfig, env: { baseUrl: string | null; fallbackBaseUrl: string | null }): ModelChain {
  const p = resolveModel(primary, { baseUrl: env.baseUrl });
  const norm = (v: string | null | undefined) => v?.trim().toLowerCase() || null;
  const sameProvider = norm(fallback.provider) !== null && norm(fallback.provider) === norm(primary.provider);
  const fallbackCfg: LlmConfig = sameProvider && !fallback.apiKey ? { ...fallback, apiKey: primary.apiKey } : fallback;
  const fallbackBase = env.fallbackBaseUrl ?? (sameProvider ? env.baseUrl : null);
  const f = fallback.provider ? resolveModel(fallbackCfg, { baseUrl: fallbackBase }) : null;
  return { primary: p, fallback: f && f.ok ? f.value : null };
}

/** LLM_MAX_RPM and LLM_MAX_WAIT_SECONDS. Bad values fall back to the defaults (pacing off, 45 s). */
export function parseResilience(env: { LLM_MAX_RPM?: string; LLM_MAX_WAIT_SECONDS?: string }): { maxRpm: number | null; maxWaitMs: number } {
  const rpm = Number(env.LLM_MAX_RPM?.trim() || '0');
  const wait = env.LLM_MAX_WAIT_SECONDS?.trim() ? Number(env.LLM_MAX_WAIT_SECONDS.trim()) : NaN;
  return {
    maxRpm: Number.isInteger(rpm) && rpm > 0 ? rpm : null,
    maxWaitMs: Number.isFinite(wait) && wait >= 0 ? Math.round(wait * 1000) : 45_000,
  };
}

/** Optional price for cost reporting: LLM_PRICE_PER_MTOK="input,output" in USD per million tokens. */
export function parsePrice(value: string | undefined | null): { input: number; output: number } | null {
  if (!value) return null;
  const [a, b] = value.split(',').map((x) => Number(x.trim()));
  if (a === undefined || b === undefined || !Number.isFinite(a) || !Number.isFinite(b) || a < 0 || b < 0) return null;
  return { input: a, output: b };
}

/** Cost in USD: the provider's own figure when it gives one (OpenRouter), else tokens x configured price, else null. */
export function computeCost(
  tokens: { input: number; output: number },
  price: { input: number; output: number } | null,
  providerCost: number | null,
): number | null {
  if (providerCost !== null && Number.isFinite(providerCost)) return providerCost;
  if (!price) return null;
  return Math.round(((tokens.input * price.input + tokens.output * price.output) / 1_000_000) * 1e6) / 1e6;
}

/** OpenRouter reports cost in providerMetadata.openrouter.usage.cost. */
export function providerCostOf(metadata: unknown): number | null {
  const cost = (metadata as { openrouter?: { usage?: { cost?: unknown } } } | undefined)?.openrouter?.usage?.cost;
  return typeof cost === 'number' ? cost : null;
}
