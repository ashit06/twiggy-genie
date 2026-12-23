import type { DomainError } from '@twiggy/contracts';
import type { ToolCallResult } from './mcp-client';

// One short line per tool call for the trace under each reply (LLD 9:
// "Blocked: contains peanut"). Built only from structured fields.

const BLOCKING = new Set(['ALLERGEN_CONFLICT', 'DIET_CONFLICT', 'RESTAURANT_CLOSED', 'OUT_OF_DELIVERY_AREA']);

export function errorSummary(error: DomainError): string {
  if (error.code === 'ALLERGEN_CONFLICT') {
    const d = error.details as { allergens?: string[]; custom?: string[] };
    const list = [...(d.allergens ?? []).map((a) => a.replace('_', ' ')), ...(d.custom ?? [])];
    if (list.length) return `Blocked: contains ${list.join(', ')}`;
  }
  if (error.code === 'DIET_CONFLICT') return `Blocked: ${error.message.replace(/\.$/, '')}`;
  if (BLOCKING.has(error.code)) return `Blocked: ${error.message.replace(/\.$/, '')}`;
  return `${error.code}: ${error.message}`.slice(0, 200);
}

type V = Record<string, unknown>;
const cartItems = (v: V) => ((v.cart as { items?: { dish_id: string; name: string; quantity: number }[] } | undefined)?.items ?? []);

export function toolSummary(name: string, args: V, result: ToolCallResult): string {
  if (!result.ok) return errorSummary(result.error);
  const v = result.value;
  switch (name) {
    case 'search_restaurants': {
      const total = Number(v.total_matches ?? 0);
      const blocked = (v.blocked_matches as unknown[] | undefined)?.length ?? 0;
      const base = total ? `${total} restaurant${total === 1 ? '' : 's'} with safe matches` : `No matches${v.empty_reason ? `: ${String(v.empty_reason)}` : ''}`;
      return blocked ? `${base} (${blocked} blocked for your profile)` : base;
    }
    case 'get_menu': {
      const dishes = (v.dishes as { orderable: boolean }[] | undefined) ?? [];
      const name = (v.restaurant as { name?: string } | undefined)?.name ?? 'Menu';
      return `${name}: ${dishes.filter((d) => d.orderable).length} of ${dishes.length} dishes orderable`;
    }
    case 'add_to_cart': {
      const item = cartItems(v).find((i) => i.dish_id === args.dish_id);
      return item ? `Added ${item.name} (now x${item.quantity})` : 'Added to cart';
    }
    case 'update_cart': {
      const item = cartItems(v).find((i) => i.dish_id === args.dish_id);
      return item ? `Set ${item.name} to x${item.quantity}` : `Removed ${String(args.dish_id)}`;
    }
    case 'view_cart': {
      const items = cartItems(v);
      const total = (v.cart as { total?: number } | undefined)?.total ?? 0;
      return items.length ? `${items.length} line${items.length === 1 ? '' : 's'}, ₹${total}` : 'Cart is empty';
    }
    case 'preview_order':
      return `Preview ₹${String(v.total)}, about ${String((v.eta as { total?: number } | undefined)?.total)} min`;
    case 'place_order':
      return `Order ${String((v.order as { id?: string } | undefined)?.id)} placed`;
    case 'track_order':
      return `Order is ${String(v.status)}`;
    case 'cancel_order':
      return `Order ${String((v.order as { id?: string } | undefined)?.id)} cancelled`;
    case 'get_profile':
      return 'Read your profile';
    default:
      return 'Done';
  }
}
