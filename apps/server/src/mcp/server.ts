import { McpServer, type AuthInfo, type McpServerFactory } from '@modelcontextprotocol/server';
import {
  AuthContextSchema,
  TOOLS,
  err,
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

export function buildMcpServer(deps: McpServerDeps, auth: AuthContext | null): McpServer {
  const server = new McpServer(
    { name: MCP_SERVER_NAME, title: 'Twiggy Genie', version: MCP_SERVER_VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );
  const h = handlers(deps.services);
  const register = <N extends ToolName>(name: N) => {
    const run = h[name] as (userId: string, input: unknown) => Promise<Result<unknown>>;
    server.registerTool(
      name,
      {
        title: TOOLS[name].annotations.title,
        description: TOOL_DESCRIPTIONS[name],
        inputSchema: toolInputSchema(name),
        outputSchema: TOOLS[name].output,
        annotations: TOOLS[name].annotations,
      },
      // The SDK has already validated and normalised the input with toolInputSchema.
      (async (input: unknown) =>
        runTool(name, () => (auth ? run(auth.userId, input ?? {}) : unauthenticated()), deps)),
    );
  };
  for (const name of Object.keys(TOOLS) as ToolName[]) register(name);
  return server;
}

export function mcpServerFactory(deps: McpServerDeps): McpServerFactory {
  return (ctx) => buildMcpServer(deps, authFromInfo(ctx.authInfo));
}
