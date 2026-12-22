import {
  CANCELLABLE_STATUSES,
  type OrderSchedule,
  type OrderStatus,
  type StageSeconds,
  type TimelineEntry,
} from '@twiggy/contracts';

// Order lifecycle (LLD 6). Everything here is a pure function of the stored
// schedule, cancelled_at and the time asked about, so a fake clock drives it.

/** Progress stages in order. CANCELLED is not a stage: it can follow PLACED or ACCEPTED. */
export const ORDER_STAGES = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'] as const;
export type OrderStage = (typeof ORDER_STAGES)[number];

/** Statuses after which nothing changes. */
export const FINAL_STATUSES: readonly OrderStatus[] = ['DELIVERED', 'CANCELLED'];

export interface OrderTiming {
  schedule: OrderSchedule;
  cancelledAt: Date | string | null;
}

const ms = (t: Date | string) => (typeof t === 'string' ? Date.parse(t) : t.getTime());

/** Absolute start time of every stage, from the moment the order was placed. */
export function buildSchedule(placedAt: Date, stages: StageSeconds): OrderSchedule {
  const at = (seconds: number) => new Date(placedAt.getTime() + seconds * 1000).toISOString();
  const accepted = stages.PLACED;
  const preparing = accepted + stages.ACCEPTED;
  const outForDelivery = preparing + stages.PREPARING;
  const delivered = outForDelivery + stages.OUT_FOR_DELIVERY;
  return {
    PLACED: placedAt.toISOString(),
    ACCEPTED: at(accepted),
    PREPARING: at(preparing),
    OUT_FOR_DELIVERY: at(outForDelivery),
    DELIVERED: at(delivered),
  };
}

/** The status at `now`. A cancelled order stays CANCELLED for good. */
export function statusAt(order: OrderTiming, now: Date): OrderStatus {
  if (order.cancelledAt !== null && ms(order.cancelledAt) <= now.getTime()) return 'CANCELLED';
  let status: OrderStatus = 'PLACED';
  for (const stage of ORDER_STAGES) {
    if (ms(order.schedule[stage]) <= now.getTime()) status = stage;
  }
  return status;
}

/** Statuses reached by `now`, oldest first, each with the time it started. */
export function timelineAt(order: OrderTiming, now: Date): TimelineEntry[] {
  const cancelled = order.cancelledAt !== null && ms(order.cancelledAt) <= now.getTime() ? ms(order.cancelledAt) : null;
  const until = cancelled ?? now.getTime();
  const entries: TimelineEntry[] = [];
  for (const stage of ORDER_STAGES) {
    // PLACED is always reached: it is the moment the order exists.
    if (stage === 'PLACED' || ms(order.schedule[stage]) <= until) {
      entries.push({ status: stage, at: new Date(ms(order.schedule[stage])).toISOString() });
    }
  }
  if (cancelled !== null) entries.push({ status: 'CANCELLED', at: new Date(cancelled).toISOString() });
  return entries;
}

export function isFinalStatus(status: OrderStatus): boolean {
  return FINAL_STATUSES.includes(status);
}

export function canCancelStatus(status: OrderStatus): boolean {
  return CANCELLABLE_STATUSES.includes(status);
}

/** Whole minutes until DELIVERED, rounded up; 0 once delivered or cancelled. */
export function minutesRemaining(order: OrderTiming, now: Date): number {
  if (isFinalStatus(statusAt(order, now))) return 0;
  return Math.max(0, Math.ceil((ms(order.schedule.DELIVERED) - now.getTime()) / 60_000));
}
