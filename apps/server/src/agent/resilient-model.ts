import { wrapLanguageModel, type LanguageModelMiddleware } from 'ai';
import { classifyModelError, safeModelErrorFields, type ModelErrorKind } from './llm-errors';
import type { ResolvedModel } from './providers';
import { PacingRefused, SlidingWindowLimiter, realTimers, type Timers } from './rate-limiter';

// Resilience for one model call (one step of a turn), not a whole turn.
//
// Genie hands streamText and generateText a single wrapped model (AI SDK
// wrapLanguageModel middleware). Every call it makes goes through `run`:
//   - a 429 or overload (502/503/504/529) BEFORE the call produced any output
//     marks that model as cooling down for the server's retry delay (Google
//     RetryInfo, retry-after-ms or Retry-After) and moves on: straight to the
//     other model if it is free, otherwise wait for the first model to come
//     free, within the turn's wait budget (LLM_MAX_WAIT_SECONDS);
//   - any other failure before output tries the other model once;
//   - once a call has produced output (text, reasoning, a tool call) it is
//     passed through as is. It is never replayed, so tools never run twice:
//     tools run in streamText, outside this wrapper, only after a call ends;
//   - cooling-down models are remembered process-wide, so the next call (any
//     user) goes straight to the other model;
//   - optional pacing (LLM_MAX_RPM) per model, see rate-limiter.ts;
//   - the caller's abort signal ends any wait at once.
//
// Switching model between steps of one turn: Gemini 3 attaches a thought
// signature to each function call and validates it when the call is sent back.
// A signature made by one model is not meant for another, so when a step goes
// to a different model than the one that made an earlier tool call of this
// turn, that call's signature is replaced by Google's documented
// "skip_thought_signature_validator" sentinel and foreign reasoning parts are
// dropped. Signatures for the model that made them are left untouched.

type V4 = ReturnType<typeof wrapLanguageModel>;
type CallOptions = Parameters<V4['doStream']>[0];
type StreamResult = Awaited<ReturnType<V4['doStream']>>;
type GenerateResult = Awaited<ReturnType<V4['doGenerate']>>;
type StreamPart = StreamResult['stream'] extends ReadableStream<infer P> ? P : never;
type PromptMessage = CallOptions['prompt'][number];

export const SKIP_THOUGHT_SIGNATURE = 'skip_thought_signature_validator';
const GOOGLE_OPTION_KEYS = ['google', 'vertex', 'googleVertex'] as const;
/** Stream parts that are not model output: a call that sent only these can still be retried. */
const NOT_OUTPUT = new Set(['stream-start', 'response-metadata', 'ping', 'raw']);

export type WaitReason = 'rate_limit' | 'overloaded' | 'pacing';

export interface WaitNotice {
  model: string;
  reason: WaitReason;
  /** Planned wait in ms. */
  ms: number;
}

export interface CallHooks {
  /**
   * Total time this wrapper may spend waiting, over all its calls; time lost
   * to silent models counts. Default: the router's maxWaitMs. 0 = never wait.
   * A function is read before each attempt.
   */
  maxWaitMs?: number | (() => number | undefined);
  /** Called when a wait starts; the returned function is called when it ends. */
  onWait?: (notice: WaitNotice) => ((end: { ok: boolean; waitedMs: number }) => void) | void;
  /** Called with the model that answered each successful call. */
  onServed?: (model: ResolvedModel) => void;
}

export interface RouterOptions {
  /** Wait budget per wrapper (per turn) in ms. Default 45 s. */
  maxWaitMs?: number;
  /** Client-side pacing per model; null or 0 = off. */
  maxRpm?: number | null;
  log?: (message: string, details?: Record<string, unknown>) => void;
  timers?: Timers;
  /** Cooldown when the provider names no delay. */
  defaultCooldownMs?: Partial<Record<Exclude<ModelErrorKind, 'abort' | 'other'>, number>>;
  /** Most model attempts for one call. */
  maxAttempts?: number;
  /** A streaming call that sends nothing for this long counts as overloaded. Default 15 s. */
  stallMs?: number;
}

/** A model that accepted the call and then went silent. Reads as an overload (504), so another model takes over. */
export class ModelStalledError extends Error {
  readonly statusCode = 504;
  readonly responseHeaders = { 'retry-after-ms': '20000' };
  constructor() {
    super('The AI model stopped responding.');
    this.name = 'ModelStalledError';
  }
}

/** Every configured model is rate limited or overloaded, and none frees up within the wait budget. */
export class ModelBusyError extends Error {
  constructor(
    /** Time until the first model is expected to be free, when known. */
    readonly retryAfterMs: number | null,
  ) {
    super('All configured AI models are busy (rate limited or overloaded).');
    this.name = 'ModelBusyError';
  }
}

export const isModelBusy = (e: unknown): e is ModelBusyError => e instanceof ModelBusyError;

interface Member {
  resolved: ResolvedModel;
  model: V4;
  limiter: SlidingWindowLimiter | null;
}

/** A quota counted per day does not come back in seconds, whatever the retry delay says. */
const DAILY_QUOTA = /per\s*day|perday/i;
const DAILY_COOLDOWN_MS = 10 * 60_000;

function sleep(ms: number, timers: Timers, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      timers.clearTimeout(handle);
      reject(signal?.reason);
    };
    const handle = timers.setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, Math.max(0, ms));
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

const optionsHaveSignature = (o: unknown): boolean =>
  typeof o === 'object' && o !== null && GOOGLE_OPTION_KEYS.some((k) => typeof (o as Record<string, Record<string, unknown> | undefined>)[k]?.thoughtSignature === 'string');

function withSignature(o: Record<string, unknown> | undefined, value: string | null): Record<string, unknown> | undefined {
  if (!o) return o;
  const out: Record<string, unknown> = { ...o };
  for (const k of GOOGLE_OPTION_KEYS) {
    const inner = out[k] as Record<string, unknown> | undefined;
    if (!inner || typeof inner.thoughtSignature !== 'string') continue;
    const copy = { ...inner };
    if (value === null) delete copy.thoughtSignature;
    else copy.thoughtSignature = value;
    out[k] = copy;
  }
  return out;
}

/**
 * Prompt for `target`: assistant messages holding a tool call that another
 * model made get the skip sentinel instead of that model's signature.
 */
export function adaptPromptForModel(prompt: CallOptions['prompt'], target: string, producedBy: ReadonlyMap<string, string>): CallOptions['prompt'] {
  if (!producedBy.size) return prompt;
  return prompt.map((m): PromptMessage => {
    if (m.role !== 'assistant') return m;
    const foreign = m.content.some((p) => p.type === 'tool-call' && producedBy.has(p.toolCallId) && producedBy.get(p.toolCallId) !== target);
    if (!foreign) return m;
    const content = m.content
      .filter((p) => p.type !== 'reasoning' && p.type !== 'reasoning-file')
      .map((p) => {
        if (!optionsHaveSignature(p.providerOptions)) return p;
        const value = p.type === 'tool-call' ? SKIP_THOUGHT_SIGNATURE : null;
        return { ...p, providerOptions: withSignature(p.providerOptions as Record<string, unknown>, value) } as typeof p;
      });
    return { ...m, content, providerOptions: withSignature(m.providerOptions as Record<string, unknown> | undefined, null) } as PromptMessage;
  });
}

interface CallState {
  waitedMs: number;
  /** toolCallId -> label of the model that produced it, for this wrapper (turn). */
  producedBy: Map<string, string>;
}

export class ModelRouter {
  private readonly members: Member[];
  private readonly cooldowns = new Map<string, number>();
  /** Why each model last cooled down, for the wait notice. */
  private readonly lastKind = new Map<string, ModelErrorKind>();
  private readonly timers: Timers;
  readonly maxWaitMs: number;

  constructor(
    models: readonly ResolvedModel[],
    private readonly opts: RouterOptions = {},
  ) {
    if (!models.length) throw new Error('ModelRouter needs at least one model');
    this.timers = opts.timers ?? realTimers;
    this.maxWaitMs = Math.max(0, opts.maxWaitMs ?? 45_000);
    const rpm = opts.maxRpm && opts.maxRpm > 0 ? Math.floor(opts.maxRpm) : null;
    // One limiter per distinct model label: quota is counted per model.
    const limiters = new Map<string, SlidingWindowLimiter>();
    this.members = models.map((resolved) => {
      let limiter: SlidingWindowLimiter | null = null;
      if (rpm) {
        limiter = limiters.get(resolved.label) ?? new SlidingWindowLimiter(rpm, this.timers);
        limiters.set(resolved.label, limiter);
      }
      return { resolved, model: wrapLanguageModel({ model: resolved.model, middleware: [] }), limiter };
    });
  }

  get labels(): string[] {
    return this.members.map((m) => m.resolved.label);
  }

  /** Ms until `label` is out of cooldown (0 when free). */
  coolingFor(label: string): number {
    const until = this.cooldowns.get(label) ?? 0;
    return Math.max(0, until - this.timers.now());
  }

  /** A model for one turn (or one extraction call). Cooldowns and pacing are shared; the wait budget is its own. */
  model(hooks: CallHooks = {}): V4 {
    const state: CallState = { waitedMs: 0, producedBy: new Map() };
    const middleware: LanguageModelMiddleware = {
      specificationVersion: 'v4',
      wrapGenerate: ({ params }) => this.run('generate', params, hooks, state) as Promise<GenerateResult>,
      wrapStream: ({ params }) => this.run('stream', params, hooks, state) as Promise<StreamResult>,
    };
    return wrapLanguageModel({ model: this.members[0]!.model, middleware });
  }

  private cool(label: string, kind: 'rate_limit' | 'overloaded', retryAfterMs: number | null, quotaId: string | null): number {
    const fallbackMs = this.opts.defaultCooldownMs?.[kind] ?? (kind === 'rate_limit' ? 10_000 : 3_000);
    let ms = retryAfterMs ?? fallbackMs;
    if (quotaId && DAILY_QUOTA.test(quotaId)) ms = Math.max(ms, DAILY_COOLDOWN_MS);
    const until = this.timers.now() + ms;
    this.cooldowns.set(label, Math.max(this.cooldowns.get(label) ?? 0, until));
    return ms;
  }

  private async waitFor(ms: number, reason: WaitReason, model: string, hooks: CallHooks, state: CallState, signal: AbortSignal | undefined, fn?: () => Promise<void>) {
    const end = hooks.onWait?.({ model, reason, ms });
    const t0 = this.timers.now();
    let ok = false;
    try {
      await (fn ? fn() : sleep(ms, this.timers, signal));
      ok = true;
    } finally {
      const waited = this.timers.now() - t0;
      state.waitedMs += waited;
      end?.({ ok, waitedMs: waited });
    }
  }

  private async run(op: 'stream' | 'generate', params: CallOptions, hooks: CallHooks, state: CallState): Promise<StreamResult | GenerateResult> {
    const signal = params.abortSignal;
    const maxAttempts = this.opts.maxAttempts ?? 8;
    const failed = new Set<string>();
    let lastError: unknown = null;
    let busyFor: number | null = null;
    for (let attempt = 0; ; attempt++) {
      if (signal?.aborted) throw signal.reason;
      const candidates = this.members.filter((m) => !failed.has(m.resolved.label));
      if (!candidates.length || attempt >= maxAttempts) {
        if (busyFor !== null) throw new ModelBusyError(busyFor);
        throw lastError ?? new Error('no model available');
      }
      const now = this.timers.now();
      const budget = (typeof hooks.maxWaitMs === 'function' ? hooks.maxWaitMs() : hooks.maxWaitMs) ?? this.maxWaitMs;
      const remaining = Math.max(0, budget - state.waitedMs);
      // The member free soonest (cooldown, then pacing); ties go to the earlier (primary) one.
      const ranked = candidates
        .map((m, i) => ({ m, i, at: Math.max(now + this.coolingFor(m.resolved.label), m.limiter ? m.limiter.estimate(now) : now) }))
        .sort((a, b) => a.at - b.at || a.i - b.i);
      const pick = ranked[0]!;
      const label = pick.m.resolved.label;
      const cooling = this.coolingFor(label);
      if (pick.at - now > remaining) {
        busyFor = pick.at - now;
        this.opts.log?.('model busy: giving up', { models: candidates.map((c) => c.resolved.label), wait_ms: busyFor, budget_left_ms: remaining });
        throw new ModelBusyError(busyFor);
      }
      if (cooling > 0) {
        const reason: WaitReason = (this.lastKind.get(label) ?? 'rate_limit') as WaitReason;
        this.opts.log?.('model busy: waiting', { model: label, wait_ms: cooling });
        await this.waitFor(cooling, reason, label, hooks, state, signal);
        continue;
      }
      if (pick.m.limiter) {
        const limiter = pick.m.limiter;
        const planned = pick.at - now;
        try {
          if (planned > 0) {
            await this.waitFor(planned, 'pacing', label, hooks, state, signal, () => limiter.acquire(now + remaining, signal));
          } else {
            await limiter.acquire(now + remaining, signal);
          }
        } catch (e) {
          if (e instanceof PacingRefused) {
            busyFor = e.waitMs || null;
            throw new ModelBusyError(busyFor);
          }
          throw e;
        }
        // It may have started cooling down while this caller was queued.
        if (this.coolingFor(label) > 0) continue;
      }
      try {
        const call = { ...params, prompt: adaptPromptForModel(params.prompt, label, state.producedBy) };
        const result = op === 'stream' ? await this.stream(pick.m, call, state) : await this.generate(pick.m, call, state);
        hooks.onServed?.(pick.m.resolved);
        return result;
      } catch (error) {
        if (signal?.aborted) throw signal.reason ?? error;
        if (error instanceof ModelStalledError) state.waitedMs += this.opts.stallMs ?? 15_000;
        const info = classifyModelError(error, this.timers.now());
        if (info.kind === 'abort') throw error;
        lastError = error;
        if (info.kind === 'rate_limit' || info.kind === 'overloaded') {
          const ms = this.cool(label, info.kind, info.retryAfterMs, info.quotaId);
          this.lastKind.set(label, info.kind);
          busyFor = ms;
          this.opts.log?.('model call failed', { ...safeModelErrorFields(error, label), cooldown_ms: ms });
        } else {
          failed.add(label);
          this.opts.log?.('model call failed', safeModelErrorFields(error, label));
        }
      }
    }
  }

  private async generate(member: Member, params: CallOptions, state: CallState): Promise<GenerateResult> {
    const result = await member.model.doGenerate(params);
    for (const c of result.content) if (c.type === 'tool-call') state.producedBy.set(c.toolCallId, member.resolved.label);
    return result;
  }

  /** `work`, or ModelStalledError when nothing arrives in time. */
  private async orStall<T>(work: PromiseLike<T>): Promise<T> {
    let handle: unknown;
    const stalled = new Promise<never>((_, reject) => {
      handle = this.timers.setTimeout(() => reject(new ModelStalledError()), this.opts.stallMs ?? 15_000);
    });
    try {
      return await Promise.race([work, stalled]);
    } finally {
      this.timers.clearTimeout(handle);
    }
  }

  /** Start the call and hold its parts until the first real output; an error before that is thrown (retryable). */
  private async stream(member: Member, params: CallOptions, state: CallState): Promise<StreamResult> {
    // Our own signal, so a stalled call is really closed and not just ignored.
    const own = new AbortController();
    const abortSignal = params.abortSignal ? AbortSignal.any([params.abortSignal, own.signal]) : own.signal;
    const starting = member.model.doStream({ ...params, abortSignal });
    let result: StreamResult;
    try {
      result = await this.orStall(starting);
    } catch (error) {
      if (error instanceof ModelStalledError) {
        own.abort();
        void Promise.resolve(starting).catch(() => undefined);
      }
      throw error;
    }
    const reader = result.stream.getReader();
    const next = async () => {
      try {
        return await this.orStall(reader.read());
      } catch (error) {
        if (error instanceof ModelStalledError) {
          void reader.cancel().catch(() => undefined);
          own.abort();
        }
        throw error;
      }
    };
    /** A failure after output is never replayed here, but the next call should prefer another model. */
    const coolAfterOutput = (error: unknown) => {
      const info = classifyModelError(error, this.timers.now());
      if (info.kind !== 'rate_limit' && info.kind !== 'overloaded') return;
      this.cool(label, info.kind, info.retryAfterMs, info.quotaId);
      this.lastKind.set(label, info.kind);
    };
    const label = member.resolved.label;
    const track = (p: StreamPart) => {
      if (p.type === 'tool-call') state.producedBy.set(p.toolCallId, label);
    };
    const held: StreamPart[] = [];
    let ended = false;
    for (;;) {
      const { value, done } = await next();
      if (done) {
        ended = true;
        break;
      }
      if (value.type === 'error') {
        void reader.cancel().catch(() => undefined);
        throw value.error;
      }
      held.push(value);
      if (!NOT_OUTPUT.has(value.type)) break;
    }
    held.forEach(track);
    const stream = new ReadableStream<StreamPart>({
      start(controller) {
        for (const p of held) controller.enqueue(p);
        if (ended) controller.close();
      },
      async pull(controller) {
        if (ended) return;
        let part: Awaited<ReturnType<typeof next>>;
        try {
          part = await next();
        } catch (error) {
          coolAfterOutput(error);
          ended = true;
          controller.enqueue({ type: 'error', error });
          controller.close();
          return;
        }
        const { value, done } = part;
        if (done) {
          ended = true;
          controller.close();
          return;
        }
        if (value.type === 'error') coolAfterOutput(value.error);
        track(value);
        controller.enqueue(value);
      },
      cancel(reason) {
        return reader.cancel(reason);
      },
    });
    return { ...result, stream };
  }
}
