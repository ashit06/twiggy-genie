import { describe, expect, it } from 'vitest';
import { expiryMinutes, tokenState } from '../src/lib/token-expiry';

const at = (iso: string) => Date.parse(iso);
const end = (value: number, now: string) => new Date(at(now) + expiryMinutes(value, 'months', at(now))! * 60_000).toISOString();

describe('token expiry', () => {
  it('minutes, hours and days', () => {
    expect(expiryMinutes(45, 'minutes', 0)).toBe(45);
    expect(expiryMinutes(2, 'hours', 0)).toBe(120);
    expect(expiryMinutes(7, 'days', 0)).toBe(10_080);
  });

  it('months follow the calendar and stay inside short months', () => {
    expect(end(1, '2026-12-26T10:00:00.000Z')).toBe('2027-01-26T10:00:00.000Z');
    expect(end(1, '2027-01-31T10:00:00.000Z')).toBe('2027-02-28T10:00:00.000Z');
    expect(end(12, '2027-03-01T10:00:00.000Z')).toBe('2028-03-01T10:00:00.000Z');
  });

  it('refuses empty, fractional, negative and over a year', () => {
    for (const v of [0, -1, 1.5, NaN, 1e12]) expect(expiryMinutes(v, 'days', 0)).toBeNull();
    expect(expiryMinutes(367, 'days', 0)).toBeNull();
    expect(expiryMinutes(13, 'months', 0)).toBeNull();
  });

  it('state: revoked wins, expiry counts from the exact moment', () => {
    const t = { revoked_at: null, expires_at: '2026-01-01T00:00:00.000Z' };
    expect(tokenState(t, at(t.expires_at) - 1)).toBe('active');
    expect(tokenState(t, at(t.expires_at))).toBe('expired');
    expect(tokenState({ ...t, revoked_at: t.expires_at }, 0)).toBe('revoked');
    expect(tokenState({ revoked_at: null, expires_at: null }, 9e15)).toBe('active');
  });
});
