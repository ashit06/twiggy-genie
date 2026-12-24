import type { OrderEventBus, OrderEventListener, OrderStatusEvent } from '@twiggy/contracts';

// In-process order event bus (LLD 6). The ticker, place and cancel publish;
// SSE streams subscribe per user and, optionally, per order. One process only:
// a second server instance has its own bus.

interface Subscription {
  userId: string;
  orderId: string | undefined;
  listener: OrderEventListener;
}

export class InProcessOrderEventBus implements OrderEventBus {
  private readonly subscriptions = new Set<Subscription>();

  private readonly publishHooks = new Set<() => void>();

  constructor(private readonly onListenerError: (error: unknown) => void = logListenerError) {}

  publish(event: OrderStatusEvent): void {
    for (const hook of this.publishHooks) hook();
    // Copy first: a listener may unsubscribe while we iterate.
    for (const s of [...this.subscriptions]) {
      if (s.userId !== event.user_id) continue;
      if (s.orderId !== undefined && s.orderId !== event.order_id) continue;
      try {
        s.listener(event);
      } catch (error) {
        // One broken listener must not stop the others or the publisher.
        this.onListenerError(error);
      }
    }
  }

  subscribe(userId: string, listener: OrderEventListener, orderId?: string): () => void {
    const s: Subscription = { userId, orderId, listener };
    this.subscriptions.add(s);
    return () => {
      this.subscriptions.delete(s);
    };
  }

  /** Called on every publish, for any user. The ticker uses it to wake up. Returns unsubscribe. */
  onPublish(hook: () => void): () => void {
    this.publishHooks.add(hook);
    return () => {
      this.publishHooks.delete(hook);
    };
  }

  /** Live subscriptions; lets tests prove an SSE stream released its own. */
  get size(): number {
    return this.subscriptions.size;
  }
}

function logListenerError(error: unknown): void {
  console.error('[orders] event listener failed:', error instanceof Error ? error.message : error);
}

export function createOrderEventBus(opts: { onListenerError?: (error: unknown) => void } = {}): InProcessOrderEventBus {
  return new InProcessOrderEventBus(opts.onListenerError);
}
