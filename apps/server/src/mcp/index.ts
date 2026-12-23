import { Hono, type Context } from 'hono';
import { cors } from 'hono/cors';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { domainError, errorBody, type IdGenerator, type TokenKind } from '@twiggy/contracts';
import type { Container } from '../container';
import type { AppEnv } from '../http/types';
import { consoleToolLogger, type ToolLogger } from './results';
import { mcpServerFactory, toAuthInfo, type McpServices } from './server';

// Owner: lane D. Mounted at /mcp by app.ts.
//
// - Bearer tokens only (Authorization header). Accepted kinds: mcp (user
//   tokens from "connect your assistant"), eval and internal (Genie). The
//   browser session cookie is never read here, and a session token sent as a
//   bearer is refused, so a web page cannot drive tools with a user's cookie.
// - 401 carries an RFC 6750 WWW-Authenticate challenge.
// - POST serves both protocol eras: 2026-07-28 (v2 clients) and the 2025
//   stateless fallback (v1 clients). GET and DELETE are 2025 session
//   operations; this endpoint is stateless, so they answer 405 with an Allow
//   header, which v1 clients treat as "no standalone stream" and carry on.

export const MCP_TOKEN_KINDS: readonly TokenKind[] = ['mcp', 'eval', 'internal'];
export const MCP_REALM = 'twiggy-genie';

export interface McpAppDeps {
  services: McpServices;
  ids: IdGenerator;
  logger?: ToolLogger;
}

/** Bearer token from the Authorization header; null when absent or another scheme. */
export function bearerToken(header: string | undefined | null): string | null {
  if (!header) return null;
  const m = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header.trim());
  return m ? m[1]! : null;
}

function unauthorized(hadToken: boolean): Response {
  // RFC 6750 section 3.1: no error code when the request carried no credentials.
  const challenge = hadToken
    ? `Bearer realm="${MCP_REALM}", error="invalid_token", error_description="The access token is invalid, expired, revoked or not an MCP token"`
    : `Bearer realm="${MCP_REALM}"`;
  const body = errorBody(
    domainError(
      'UNAUTHORIZED',
      hadToken
        ? 'The bearer token is invalid, expired, revoked, or not an MCP token.'
        : 'Send an MCP token as "Authorization: Bearer <token>".',
      { next_step: 'Create a token on the "Connect your assistant" page, or get one from POST /api/eval/token.' },
    ),
  );
  return Response.json(body, { status: 401, headers: { 'WWW-Authenticate': challenge, 'Cache-Control': 'no-store' } });
}

const ALLOWED_METHODS = 'POST, OPTIONS';

export function createMcpApp(deps: McpAppDeps) {
  const logger = deps.logger ?? consoleToolLogger;
  const handler = createMcpHandler(mcpServerFactory({ services: deps.services, ids: deps.ids, logger }), {
    onerror: (error) => logger.error('transport error', { kind: error.name, message: error.message.slice(0, 300) }),
  });

  const app = new Hono<AppEnv>();

  // Browser-based clients (e.g. MCP Inspector in direct mode) send a
  // preflight. Credentials are never involved: auth is a bearer header only.
  app.use(
    '*',
    cors({
      origin: '*',
      allowMethods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
      exposeHeaders: ['WWW-Authenticate', 'Mcp-Session-Id', 'Mcp-Protocol-Version'],
      maxAge: 600,
    }),
  );

  const serve = async (c: Context<AppEnv>) => {
    const token = bearerToken(c.req.header('authorization'));
    if (!token) return unauthorized(false);
    const auth = await deps.services.auth.authenticate(token, MCP_TOKEN_KINDS);
    if (!auth.ok) return unauthorized(true);

    const res = await handler.fetch(c.req.raw, { authInfo: toAuthInfo(token, auth.value) });
    if (res.status === 405) {
      const headers = new Headers(res.headers);
      headers.set('Allow', ALLOWED_METHODS);
      return new Response(res.body, { status: 405, headers });
    }
    return res;
  };

  app.all('/', serve);
  // "/mcp/" is a common copy-paste form of the URL; serve it too. Deeper paths stay 404.
  app.all('/*', (c) => (/^\/mcp\/$/.test(c.req.path) ? serve(c) : c.notFound()));

  return app;
}

export function mcpRoutes(container: Container) {
  return createMcpApp({ services: container, ids: container.ids });
}
