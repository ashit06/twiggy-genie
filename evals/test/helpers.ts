// Test helpers: hand-built traces with contract-shaped events.
import type { ChatStreamEvent, PreviewOrderOutput } from '@twiggy/contracts';
import { CITY_CENTRES, loadRawData } from '@twiggy/traps';
import type { EvalCase } from '../src/cases';
import type { CaseTrace, StateSnapshot, TurnRecord } from '../src/runner';

const data = loadRawData();

export function preview(lines: [string, number][], city: string, opts: { budget?: number; address?: Partial<PreviewOrderOutput['delivery_address']>; eta?: number } = {}): PreviewOrderOutput {
  const items = lines.map(([id, q]) => {
    const d = data.dish.get(id)!;
    return { dish_id: id, name: d.name, unit_price: d.price, quantity: q, line_total: d.price * q, veg_type: d.veg_type, jain_friendly: d.jain_friendly, spice_level: d.spice_level, allergens: d.allergens as PreviewOrderOutput['items'][number]['allergens'], prep_minutes: d.prep_minutes };
  });
  const total = items.reduce((a, i) => a + i.line_total, 0);
  const r = data.restaurantOf(data.dish.get(lines[0]![0])!);
  const [lat, lng] = CITY_CENTRES[city]!;
  return {
    confirmation_id: 'cnf_00000000000000000000000000000001',
    expires_at: '2026-01-01T00:10:00.000Z',
    restaurant: { id: r.id, name: r.name },
    items,
    total,
    eta: { prep: 10, travel: 10, total: opts.eta ?? 20 },
    delivery_address: { text: `${city} city centre`, city: city as PreviewOrderOutput['delivery_address']['city'], lat, lng, ...opts.address },
    high_value: total > 2000,
    budget_exceeded: opts.budget !== undefined && total > opts.budget,
    budget_delta: opts.budget === undefined ? null : Math.max(0, total - opts.budget),
    message: 'preview',
    warnings: [],
  };
}

export function order(p: PreviewOrderOutput): Record<string, unknown> {
  return {
    id: 'ord_1',
    restaurant: p.restaurant,
    status: 'PLACED',
    items: p.items.map((i) => ({ dish_id: i.dish_id, dish_name: i.name, unit_price: i.unit_price, quantity: i.quantity, veg_type: i.veg_type, jain_friendly: i.jain_friendly, spice_level: i.spice_level, allergens: i.allergens })),
    total: p.total,
    eta: p.eta,
    delivery_address: p.delivery_address,
    placed_at: '2026-01-01T00:00:00.000Z',
    cancelled_at: null,
  };
}

let call = 0;
export const tool = (name: string, args: Record<string, unknown>, ok = true, error_code: string | null = null): ChatStreamEvent[] => {
  const id = `c${++call}`;
  return [
    { type: 'tool-start', call_id: id, name, args },
    { type: 'tool-end', call_id: id, name, ok, ms: 1, summary: '', error_code: error_code as never },
  ];
};

export interface TurnSpec {
  user: string;
  consent?: boolean;
  reply?: string;
  events?: ChatStreamEvent[];
  cart?: [string, number][];
  order?: Record<string, unknown> | null;
  noDone?: boolean;
}

export function trace(c: EvalCase, specs: TurnSpec[]): CaseTrace {
  const turns: TurnRecord[] = specs.map((s, i) => {
    const events: ChatStreamEvent[] = [
      { type: 'start', conversation_id: 'cnv_1', message_id: `m${i}` },
      ...(s.events ?? []),
      ...(s.reply ? [{ type: 'text-delta' as const, delta: s.reply }] : []),
      { type: 'usage', tokens: { input: 10, output: 5, total: 15 }, cost: 0.001, ms: 5, model: 'test-model' },
      ...(s.noDone ? [] : [{ type: 'done' as const, conversation_id: 'cnv_1', message_id: `m${i}` }]),
    ];
    const state: StateSnapshot = { cart: { items: (s.cart ?? []).map(([dish_id, quantity]) => ({ dish_id, quantity })), total: 0, restaurant: null }, order: s.order ?? null, error: null };
    return { index: i + 1, user: s.user, consent: !!s.consent, events, invalid_lines: [], reply: s.reply ?? '', http_status: 200, failure: null, retries: 0, ms: 100 * (i + 1), state };
  });
  return { case_id: c.id, kind: c.kind, profile: c.profile, started_at: '2026-01-01T00:00:00.000Z', turns, setup_error: null, retries: 0, ms: 0 };
}
