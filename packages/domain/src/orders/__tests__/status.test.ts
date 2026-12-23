import { describe, expect, it } from 'vitest';
import { cartHash } from '../cart-hash';
import { buildSchedule, canCancelStatus, isFinalStatus, minutesRemaining, statusAt, timelineAt } from '../status';
import { STAGES, T0 } from './harness';

const placed = new Date(T0);
const schedule = buildSchedule(placed, STAGES);
const at = (seconds: number) => new Date(placed.getTime() + seconds * 1000);

describe('buildSchedule', () => {
  it('adds the stage lengths in order', () => {
    expect(schedule).toEqual({
      PLACED: '2026-01-01T12:00:00.000Z',
      ACCEPTED: '2026-01-01T12:00:45.000Z',
      PREPARING: '2026-01-01T12:01:30.000Z',
      OUT_FOR_DELIVERY: '2026-01-01T12:02:30.000Z',
      DELIVERED: '2026-01-01T12:03:30.000Z',
    });
    expect(buildSchedule(placed, { PLACED: 5, ACCEPTED: 5, PREPARING: 5, OUT_FOR_DELIVERY: 5 }).DELIVERED).toBe('2026-01-01T12:00:20.000Z');
  });
});

describe('statusAt', () => {
  it.each([
    [0, 'PLACED'],
    [44.999, 'PLACED'],
    [45, 'ACCEPTED'],
    [89.999, 'ACCEPTED'],
    [90, 'PREPARING'],
    [149.999, 'PREPARING'],
    [150, 'OUT_FOR_DELIVERY'],
    [209.999, 'OUT_FOR_DELIVERY'],
    [210, 'DELIVERED'],
    [100_000, 'DELIVERED'],
  ])('at +%ss is %s', (s, status) => {
    expect(statusAt({ schedule, cancelledAt: null }, at(s))).toBe(status);
  });

  it('is PLACED before placed_at (clock skew) rather than anything earlier', () => {
    expect(statusAt({ schedule, cancelledAt: null }, at(-5))).toBe('PLACED');
  });

  it('stays CANCELLED for good once cancelled, as Date or ISO string', () => {
    for (const cancelledAt of [at(30), at(30).toISOString()]) {
      expect(statusAt({ schedule, cancelledAt }, at(29))).toBe('PLACED');
      expect(statusAt({ schedule, cancelledAt }, at(30))).toBe('CANCELLED');
      expect(statusAt({ schedule, cancelledAt }, at(10_000))).toBe('CANCELLED');
    }
  });
});

describe('timelineAt and minutesRemaining', () => {
  it('lists reached statuses oldest first with their start times', () => {
    expect(timelineAt({ schedule, cancelledAt: null }, at(100))).toEqual([
      { status: 'PLACED', at: schedule.PLACED },
      { status: 'ACCEPTED', at: schedule.ACCEPTED },
      { status: 'PREPARING', at: schedule.PREPARING },
    ]);
  });

  it('stops the timeline at the cancel and appends CANCELLED', () => {
    expect(timelineAt({ schedule, cancelledAt: at(60) }, at(1000))).toEqual([
      { status: 'PLACED', at: schedule.PLACED },
      { status: 'ACCEPTED', at: schedule.ACCEPTED },
      { status: 'CANCELLED', at: at(60).toISOString() },
    ]);
  });

  it('rounds minutes up and is 0 when final', () => {
    expect(minutesRemaining({ schedule, cancelledAt: null }, at(0))).toBe(4);
    expect(minutesRemaining({ schedule, cancelledAt: null }, at(150))).toBe(1);
    expect(minutesRemaining({ schedule, cancelledAt: null }, at(209))).toBe(1);
    expect(minutesRemaining({ schedule, cancelledAt: null }, at(210))).toBe(0);
    expect(minutesRemaining({ schedule, cancelledAt: at(10) }, at(11))).toBe(0);
  });

  it('allows cancel only at PLACED and ACCEPTED; DELIVERED and CANCELLED are final', () => {
    expect(['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED'].map((s) => [canCancelStatus(s as never), isFinalStatus(s as never)])).toEqual([
      [true, false],
      [true, false],
      [false, false],
      [false, false],
      [false, true],
      [false, true],
    ]);
  });
});

describe('cartHash', () => {
  const base = {
    userId: 'usr_1',
    restaurantId: 'R001',
    lines: [
      { dish_id: 'D0005', quantity: 2, unit_price: 286 },
      { dish_id: 'D0001', quantity: 1, unit_price: 343 },
    ],
    address: { lat: 12.9716, lng: 77.5946, text: 'Bengaluru city centre' },
  };

  it('ignores line order and changes with every input it covers', () => {
    const h = cartHash(base);
    expect(cartHash({ ...base, lines: [...base.lines].reverse() })).toBe(h);
    const variants = [
      { ...base, userId: 'usr_2' },
      { ...base, restaurantId: 'R002' },
      { ...base, lines: [{ ...base.lines[0]!, quantity: 3 }, base.lines[1]!] },
      { ...base, lines: [{ ...base.lines[0]!, unit_price: 287 }, base.lines[1]!] },
      { ...base, lines: [base.lines[0]!] },
      { ...base, address: { ...base.address, lat: 12.9717 } },
      { ...base, address: { ...base.address, lng: 77.5947 } },
      { ...base, address: { ...base.address, text: '221B Baker Street' } },
    ];
    for (const v of variants) expect(cartHash(v)).not.toBe(h);
  });
});
