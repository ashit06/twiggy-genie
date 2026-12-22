import { describe, expect, it, vi } from 'vitest';
import type { OrderStatusEvent } from '@twiggy/contracts';
import { createOrderEventBus } from '../event-bus';

const event = (user_id: string, order_id: string): OrderStatusEvent => ({
  order_id,
  user_id,
  status: 'ACCEPTED',
  at: '2026-01-01T12:00:45.000Z',
  minutes_remaining: 3,
  can_cancel: true,
});

describe('in-process order event bus', () => {
  it('delivers only the subscriber\'s own events, optionally for one order', () => {
    const bus = createOrderEventBus();
    const all: string[] = [];
    const one: string[] = [];
    bus.subscribe('usr_a', (e) => all.push(e.order_id));
    bus.subscribe('usr_a', (e) => one.push(e.order_id), 'ord_2');
    bus.publish(event('usr_a', 'ord_1'));
    bus.publish(event('usr_a', 'ord_2'));
    bus.publish(event('usr_b', 'ord_2'));
    expect(all).toEqual(['ord_1', 'ord_2']);
    expect(one).toEqual(['ord_2']);
  });

  it('unsubscribe releases the listener', () => {
    const bus = createOrderEventBus();
    const seen: string[] = [];
    const off = bus.subscribe('usr_a', (e) => seen.push(e.order_id));
    expect(bus.size).toBe(1);
    off();
    off();
    expect(bus.size).toBe(0);
    bus.publish(event('usr_a', 'ord_1'));
    expect(seen).toEqual([]);
  });

  it('a throwing listener does not stop the others, and one may unsubscribe while publishing', () => {
    const onListenerError = vi.fn();
    const bus = createOrderEventBus({ onListenerError });
    const seen: string[] = [];
    bus.subscribe('usr_a', () => {
      throw new Error('boom');
    });
    const off = bus.subscribe('usr_a', () => off());
    bus.subscribe('usr_a', (e) => seen.push(e.order_id));
    bus.publish(event('usr_a', 'ord_1'));
    expect(seen).toEqual(['ord_1']);
    expect(onListenerError).toHaveBeenCalledTimes(1);
    expect(bus.size).toBe(2);
  });
});
