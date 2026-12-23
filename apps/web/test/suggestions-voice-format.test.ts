import { describe, expect, it } from 'vitest';
import { countdown, rupees } from '../src/lib/format';
import { istHour, mealFor, suggestionsFor } from '../src/lib/suggestions';
import { canListen, canSpeak, speakable } from '../src/lib/voice';

describe('B3 time-of-day suggestions', () => {
  it('uses the hour in India, whatever the machine time zone', () => {
    expect(istHour(new Date('2026-12-23T02:30:00Z'))).toBe(8);
    expect(istHour(new Date('2026-12-23T18:29:00Z'))).toBe(23);
    expect(istHour(new Date('2026-12-23T18:30:00Z'))).toBe(0);
  });

  it('maps hours to meals at the boundaries', () => {
    expect([4, 5, 10, 11, 15, 16, 18, 19, 22, 23].map(mealFor)).toEqual([
      'late', 'breakfast', 'breakfast', 'lunch', 'lunch', 'snack', 'snack', 'dinner', 'dinner', 'late',
    ]);
  });

  it('puts "My usual" first only when there are past orders', () => {
    const at = new Date('2026-12-23T14:30:00Z');
    expect(suggestionsFor(at).chips[0]!.label).not.toBe('My usual');
    expect(suggestionsFor(at, { hasOrders: true }).chips[0]).toEqual({ label: 'My usual', message: 'Order my usual' });
    expect(suggestionsFor(at).meal).toBe('dinner');
  });
});

describe('voice helpers', () => {
  it('turns markdown into plain speech and reads rupees as words', () => {
    expect(speakable('How about **Paneer Tikka** from [Spice](http://x)? ₹1,240, `code`.')).toBe('How about Paneer Tikka from Spice? 1,240 rupees, code.');
  });

  it('reports no support outside a browser', () => {
    expect(canListen()).toBe(false);
    expect(canSpeak()).toBe(false);
  });
});

describe('format', () => {
  it('formats rupees with Indian grouping and countdowns', () => {
    expect(rupees(124000)).toBe('₹1,24,000');
    expect(countdown(65_000)).toBe('1:05');
    expect(countdown(-5)).toBe('0:00');
  });
});
