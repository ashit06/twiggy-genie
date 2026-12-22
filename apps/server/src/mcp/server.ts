import { McpServer, type AuthInfo, type McpServerFactory } from '@modelcontextprotocol/server';
import {
  AuthContextSchema,
  TOOLS,
  err,
  parseToolInput,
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
    validate: (value: unknown) => ({ value: (value ?? {}) as never }),
  };
  return { '~standard': standard } as { readonly '~standard': typeof std };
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
      return run(auth.userId, parsed.data);
    };
    server.registerTool(
      name,
      {
        title: TOOLS[name].annotations.title,
        description: TOOL_DESCRIPTIONS[name],
        inputSchema: publishedInputSchema(name),
        outputSchema: TOOLS[name].output,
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
