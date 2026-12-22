import { Hono, type Context } from 'hono';
import { TOOLS, domainError, parseToolInput, type ToolInput, type ToolName } from '@twiggy/contracts';
import type { Container } from '../../container';
import { sendError } from '../../http/errors';
import type { AppEnv } from '../../http/types';
import { requireAuth } from '../auth/middleware';

// Owner: lane B. Mounted at /api (LLD 4):
//   GET   /restaurants             search_restaurants, query params (cookie or bearer)
//   GET   /restaurants/:id/menu    get_menu (cookie or bearer)
//   GET   /cart                    view_cart (session cookie)
//   PATCH /cart/items              update_cart: sets a quantity, 0 removes (session cookie)
// Routes only parse, call the same services as MCP, and validate the output
// against the published schema. No business rules live here.

type Parsed<N extends ToolName> = { ok: true; data: ToolInput<N> } | { ok: false; message: string; issues: unknown[] };

function parse<N extends ToolName>(name: N, raw: unknown): Parsed<N> {
  const r = parseToolInput(name, raw);
  if (r.success) return { ok: true, data: r.data };
  const issues = r.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  return { ok: false, message: issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; '), issues };
}

const invalid = (c: Context, message: string, issues: unknown[]) =>
  sendError(c, domainError('VALIDATION_ERROR', message || 'Invalid request.', { details: { issues } }));

/** Query string to a plain object: repeated keys become arrays, single keys stay strings (comma lists are split by the tool parser). */
function queryObject(c: Context): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, values] of Object.entries(c.req.queries())) {
    if (values?.length) out[k] = values.length === 1 ? values[0]! : values;
  }
  return out;
}

export function commerceRoutes(container: Container) {
  const app = new Hono<AppEnv>();
  const anyToken = requireAuth(container);
  const session = requireAuth(container, ['session']);
  app.use('/restaurants', anyToken);
  app.use('/restaurants/*', anyToken);
  app.use('/cart', session);
  app.use('/cart/*', session);

  app.get('/restaurants', async (c) => {
    const input = parse('search_restaurants', queryObject(c));
    if (!input.ok) return invalid(c, input.message, input.issues);
    const r = await container.catalog.search(c.var.auth.userId, input.data);
    if (!r.ok) return sendError(c, r.error);
    return c.json(TOOLS.search_restaurants.output.parse(r.value));
  });

  app.get('/restaurants/:id/menu', async (c) => {
    const input = parse('get_menu', { ...queryObject(c), restaurant_id: c.req.param('id') });
    if (!input.ok) return invalid(c, input.message, input.issues);
    const r = await container.catalog.getMenu(c.var.auth.userId, input.data);
    if (!r.ok) return sendError(c, r.error);
    return c.json(TOOLS.get_menu.output.parse(r.value));
  });

  app.get('/cart', async (c) => {
    const r = await container.cart.get(c.var.auth.userId);
    if (!r.ok) return sendError(c, r.error);
    return c.json(TOOLS.view_cart.output.parse(r.value));
  });

  app.patch('/cart/items', async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return invalid(c, 'Body must be JSON, e.g. {"dish_id": "D0001", "quantity": 2}.', []);
    }
    const input = parse('update_cart', body);
    if (!input.ok) return invalid(c, input.message, input.issues);
    const r = await container.cart.update(c.var.auth.userId, input.data);
    if (!r.ok) return sendError(c, r.error);
    return c.json(TOOLS.update_cart.output.parse(r.value));
  });

  return app;
}
