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
  /** The server's own public URL; its host is trusted for browser requests (DNS rebinding check). */
  publicBaseUrl?: string;
}

/* ------------------------------ DNS rebinding ------------------------------ */

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function hostnameOf(hostHeader: string): string {
  const h = hostHeader.trim().toLowerCase();
  if (h.startsWith('[')) return h.slice(0, h.indexOf(']') + 1);
  return h.split(':')[0]!;
}

const isLoopback = (hostname: string) => LOOPBACK_HOSTS.has(hostname) || /^127(\.\d{1,3}){3}$/.test(hostname) || hostname.endsWith('.localhost');

/**
 * MCP transport security (DNS rebinding). A browser always sends Origin on a
 * POST. In a rebinding attack the page's origin and the Host header both name
 * the attacker's domain, which now resolves to this server. So:
 *
 * - No Origin: not a browser (hosted assistants, CLI and SDK clients). Allowed.
 * - Origin on loopback (MCP Inspector in the browser, local tools), or the
 *   server's own public origin: allowed.
 * - Any other Origin: allowed only when the Host header is this server's own
 *   public host or loopback, i.e. a real cross-origin call to our real name
 *   (a browser-based client on another site). A foreign Host with a foreign
 *   Origin is the rebinding shape and gets 403.
 *
 * Refusing every foreign Origin outright would break browser-based clients
 * hosted on other sites, and the bearer token already keeps such a page from
 * acting for a user it has no token for; the Host check closes the rebinding
 * path without that cost.
 */
export function originAllowed(origin: string | undefined, host: string | undefined, publicBaseUrl: string | undefined): boolean {
  if (!origin) return true;
  let originUrl: URL;
  try {
    originUrl = new URL(origin);
  } catch {
    return false; // "null" or garbage from a browser: refuse
  }
  const own = (() => {
    try {
      return publicBaseUrl ? new URL(publicBaseUrl) : null;
    } catch {
      return null;
    }
  })();
  const originHost = originUrl.hostname.toLowerCase();
  if (isLoopback(originHost) || isLoopback(`[${originHost}]`)) return true;
  if (own && originUrl.origin === own.origin) return true;
  if (!host) return false;
  const hostName = hostnameOf(host);
  return isLoopback(hostName) || (own !== null && hostName === own.hostname.toLowerCase());
}

function forbiddenOrigin(): Response {
  return Response.json(
    errorBody(
      domainError('UNAUTHORIZED', 'This Origin may not call /mcp on this host (DNS rebinding protection).', {
        next_step: 'Call the server by its own public URL, or from a client without a browser Origin.',
      }),
    ),
    { status: 403, headers: { 'Cache-Control': 'no-store' } },
  );
}

/**
 * Treat `"arguments": null` in tools/call as no arguments ({}), as LLD 5
 * "lenient input" promises, instead of letting the SDK refuse the whole
 * request with a JSON-RPC protocol error (attack finding 8).
 */
export async function withNullArgumentsFixed(req: Request): Promise<Request> {
  if (req.method !== 'POST' || !(req.headers.get('content-type') ?? '').includes('json')) return req;
  const text = await req.text();
  let changed = false;
  let body: unknown;
  try {
    body = JSON.parse(text);
    const fix = (m: unknown) => {
      if (m && typeof m === 'object' && (m as { method?: unknown }).method === 'tools/call') {
        const params = (m as { params?: Record<string, unknown> }).params;
        if (params && typeof params === 'object' && 'arguments' in params && params.arguments === null) {
          params.arguments = {};
          changed = true;
        }
      }
    };
    if (Array.isArray(body)) body.forEach(fix);
    else fix(body);
  } catch {
    changed = false;
  }
  const headers = new Headers(req.headers);
  if (changed) headers.delete('content-length');
  return new Request(req.url, { method: req.method, headers, body: changed ? JSON.stringify(body) : text });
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

  // DNS rebinding check, before CORS answers a preflight.
  app.use('*', async (c, next) => {
    // The Node adapter builds the request URL from the Host header, so the URL's host is the Host the browser sent.
    const host = c.req.header('host') ?? new URL(c.req.url).host;
    if (!originAllowed(c.req.header('origin'), host, deps.publicBaseUrl)) return forbiddenOrigin();
    await next();
  });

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

    const res = await handler.fetch(await withNullArgumentsFixed(c.req.raw), { authInfo: toAuthInfo(token, auth.value) });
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
  return createMcpApp({ services: container, ids: container.ids, publicBaseUrl: container.config.publicBaseUrl });
}
