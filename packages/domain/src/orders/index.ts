// Orders (LLD 6), owner the orders module: OrderService on Postgres, statusAt, the
// one-second ticker and the in-process event bus.
export { createOrderService, PostgresOrderService } from './service';
export type { OrderCatalog, OrderGuardrails, OrderProfileSource, OrderServiceDeps } from './service';
export { createOrderEventBus, InProcessOrderEventBus } from './event-bus';
export { createOrderTicker } from './ticker';
export type { OrderTicker, OrderTickerDeps } from './ticker';
export {
  ORDER_STAGES,
  FINAL_STATUSES,
  buildSchedule,
  canCancelStatus,
  isFinalStatus,
  minutesRemaining,
  statusAt,
  timelineAt,
} from './status';
export type { OrderStage, OrderTiming } from './status';
export { cartHash } from './cart-hash';
export type { HashLine } from './cart-hash';
