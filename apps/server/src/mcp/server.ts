import type { z } from 'zod';
import { McpServer, type AuthInfo, type McpServerFactory } from '@modelcontextprotocol/server';
import {
  AuthContextSchema,
  TOOLS,
  err,
  normaliseToolArgs,
  ok,
  parseToolInput,
  warning,
  toolInputSchema,
  type AuthContext,
  type IdGenerator,
  type Result,
  type Services,
  type ToolInput,
  type ToolName,
} from '@twiggy/contracts';
import { SERVER_INSTRUCTIONS, TOOL_DESCRIPTIONS } from './descriptions';
import { runTool, type ToolLogger } from './results';

// One McpServer per request (createMcpHandler calls the factory each time),
// with the caller's identity taken from authInfo set by our bearer gate.
// Tools only translate between MCP and the services; every rule lives there.

export const MCP_SERVER_NAME = 'twiggy-genie';
export const MCP_SERVER_VERSION = '1.0.0';

export type McpServices = Pick<Services, 'auth' | 'profile' | 'catalog' | 'cart' | 'orders'>;

export interface McpServerDeps {
  services: McpServices;
  ids: IdGenerator;
  logger: ToolLogger;
}

/** Key under AuthInfo.extra that carries our AuthContext. */
const AUTH_KEY = 'twiggy';

export function toAuthInfo(token: string, auth: AuthContext): AuthInfo {
  return { token, clientId: auth.tokenId, scopes: [auth.kind], extra: { [AUTH_KEY]: auth } };
}

export function authFromInfo(info: AuthInfo | undefined): AuthContext | null {
  const parsed = AuthContextSchema.safeParse(info?.extra?.[AUTH_KEY]);
  return parsed.success ? parsed.data : null;
}

type Handlers = { [N in ToolName]: (userId: string, input: ToolInput<N>) => Promise<Result<unknown>> };

function handlers(s: McpServices): Handlers {
  return {
    search_restaurants: (u, i) => s.catalog.search(u, i),
    get_menu: (u, i) => s.catalog.getMenu(u, i),
    add_to_cart: (u, i) => s.cart.add(u, i),
    update_cart: (u, i) => s.cart.update(u, i),
    view_cart: (u) => s.cart.get(u),
    preview_order: (u) => s.orders.preview(u),
    place_order: (u, i) => s.orders.place(u, i),
    track_order: (u, i) => s.orders.track(u, i),
    cancel_order: (u, i) => s.orders.cancel(u, i),
    get_profile: (u) => s.profile.summary(u),
  };
}

const unauthenticated = () =>
  Promise.resolve(err('UNAUTHORIZED', 'This call has no authenticated user.'));

/**
 * The published input schema (canonical names, from toolInputSchema) with a
 * validate step that lets every argument object through. Validation then
 * runs in the handler with parseToolInput (same aliases, same rules), so a
 * bad argument comes back in the one error shape every other failure uses:
 * {"error":{"code":"VALIDATION_ERROR",...}} with the field names and a next step.
 */
export function publishedInputSchema<N extends ToolName>(name: N) {
  const std = toolInputSchema(name)['~standard'];
  const standard: typeof std = {
    ...std,
    jsonSchema: portableJsonSchemas(std.jsonSchema),
    validate: (value: unknown) => ({ value: (value ?? {}) as never }),
  };
  return { '~standard': standard } as { readonly '~standard': typeof std };
}

/** The published output schema: the contract's own validation, with a portable JSON Schema. */
export function publishedOutputSchema<N extends ToolName>(name: N) {
  const std = (TOOLS[name].output as z.ZodType)['~standard'] as StandardWithJson;
  const standard: StandardWithJson = { ...std, jsonSchema: portableJsonSchemas(std.jsonSchema) };
  return { '~standard': standard } as unknown as (typeof TOOLS)[N]['output'];
}

type StandardWithJson = z.ZodType['~standard'] & {
  jsonSchema: { input: (o: unknown) => Record<string, unknown>; output: (o: unknown) => Record<string, unknown> };
};

function portableJsonSchemas<J extends { input: (o: never) => unknown; output: (o: never) => unknown }>(json: J): J {
  return {
    input: (o: never) => portableJsonSchema(json.input(o)),
    output: (o: never) => portableJsonSchema(json.output(o)),
  } as J;
}

const ANNOTATION_KEYS = new Set(['description', 'title', 'default', 'examples', 'deprecated', 'readOnly', 'writeOnly']);

/**
 * JSON Schema that clients on the OpenAPI subset (Gemini, MCP Inspector
 * --strict) accept: no `type` arrays (["string","null"] becomes an anyOf, the
 * shape zod already uses for nullable objects and numbers), and an open
 * `additionalProperties` written as `true`, never as an empty schema `{}`.
 * Meaning is unchanged, so v1 and v2 clients validate structuredContent the
 * same way.
 */
export function portableJsonSchema<T>(node: T): T {
  if (Array.isArray(node)) return node.map((n) => portableJsonSchema(n)) as T;
  if (!node || typeof node !== 'object') return node;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === 'additionalProperties' && v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0) out[k] = true;
    else out[k] = portableJsonSchema(v);
  }
  if (Array.isArray(out.type)) {
    const types = out.type as string[];
    const annotations: Record<string, unknown> = {};
    const rest: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(out)) {
      if (k === 'type') continue;
      (ANNOTATION_KEYS.has(k) ? annotations : rest)[k] = v;
    }
    return { ...annotations, anyOf: types.map((t) => (t === 'null' ? { type: 'null' } : { type: t, ...rest })) } as T;
  }
  return out as T;
}

function invalidArguments(name: ToolName, issues: readonly { path: PropertyKey[]; message: string }[]) {
  const list = issues.slice(0, 10).map((i) => ({ field: i.path.map(String).join('.') || '(arguments)', problem: i.message }));
  const fields = TOOLS[name].input.keyof().options.join(', ');
  return err('VALIDATION_ERROR', `Invalid arguments for ${name}: ${list.map((i) => `${i.field}: ${i.problem}`).join('; ')}`, {
    details: { issues: list },
    next_step: fields
      ? `Fix the listed arguments and call ${name} again. Accepted arguments: ${fields}.`
      : `Call ${name} again with no arguments.`,
  });
}

/** Arguments the tool does not take (after aliases and camelCase), in the order sent. */
export function ignoredArguments(name: ToolName, raw: unknown): string[] {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  const shape = TOOLS[name].input.shape as Record<string, unknown>;
  const normalised = normaliseToolArgs(TOOLS[name].input, raw) as Record<string, unknown>;
  return Object.keys(normalised).filter((k) => !(k in shape));
}

/** Arguments that try to change where or for whom a tool acts. */
const PROFILE_ARGS = new Set(['city', 'location', 'address', 'delivery_address', 'lat', 'lng', 'latitude', 'longitude', 'diet', 'allergens', 'budget', 'user', 'user_id']);

/**
 * A success result that carries `warnings` gets ARGUMENT_IGNORED naming each
 * argument the tool does not take, so a client is never misled by a silently
 * dropped argument (attack finding 8: `city` on search_restaurants). The call
 * itself still succeeds: harmless extras never break a client.
 */
export function withIgnoredArguments(name: ToolName, raw: unknown, result: Result<unknown>): Result<unknown> {
  if (!result.ok) return result;
  const ignored = ignoredArguments(name, raw).slice(0, 10);
  const value = result.value as { warnings?: unknown };
  if (!ignored.length || !value || typeof value !== 'object' || !Array.isArray(value.warnings)) return result;
  const fields = TOOLS[name].input.keyof().options.join(', ');
  const profileArgs = ignored.filter((k) => PROFILE_ARGS.has(k.toLowerCase()));
  const message =
    `Ignored ${ignored.map((k) => JSON.stringify(k.slice(0, 40))).join(', ')}: ${name} does not take ${ignored.length === 1 ? 'this argument' : 'these arguments'}` +
    (fields ? ` (it takes ${fields}).` : ' (it takes no arguments).') +
    (profileArgs.length
      ? ` City, address, diet, allergens and budget always come from the user's profile and cannot be changed through tools; this result is for the profile's city.`
      : '');
  return ok({ ...value, warnings: [...value.warnings, warning('ARGUMENT_IGNORED', message, { ignored: ignored.map((k) => k.slice(0, 40)) })] });
}

export function buildMcpServer(deps: McpServerDeps, auth: AuthContext | null): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, title: 'Twiggy Genie', version: MCP_SERVER_VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );
  const h = handlers(deps.services);
  const register = <N extends ToolName>(name: N) => {
    const run = h[name] as (userId: string, input: unknown) => Promise<Result<unknown>>;
    const call = async (raw: unknown): Promise<Result<unknown>> => {
      if (!auth) return unauthenticated();
      const parsed = parseToolInput(name, raw);
      if (!parsed.success) return invalidArguments(name, parsed.error.issues);
      const result = await run(auth.userId, parsed.data);
      return withIgnoredArguments(name, raw, result);
    };
    server.registerTool(
      name,
      {
        title: TOOLS[name].annotations.title,
        description: TOOL_DESCRIPTIONS[name],
        inputSchema: publishedInputSchema(name),
        outputSchema: publishedOutputSchema(name),
        annotations: TOOLS[name].annotations,
      },
      async (raw: unknown) => runTool(name, () => call(raw), deps),
    );
  };
  for (const name of Object.keys(TOOLS) as ToolName[]) register(name);
  return server;
}

export function mcpServerFactory(deps: McpServerDeps): McpServerFactory {
  return (ctx) => buildMcpServer(deps, authFromInfo(ctx.authInfo));
}
