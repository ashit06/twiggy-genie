import { describe, expect, it } from 'vitest';
import { cleanDisplayName, displayNameFromEmail, uniqueName } from './names';

describe('display names never expose the email', () => {
  it('takes the leading letters of the local part', () => {
    expect(displayNameFromEmail('priya.sharma+food@example.in')).toBe('Priya');
    expect(displayNameFromEmail('RAHUL_99@x.com')).toBe('Rahul');
    expect(displayNameFromEmail('a1@x.com')).toBe('Guest');
    expect(displayNameFromEmail('12345@x.com')).toBe('Guest');
    expect(displayNameFromEmail(null)).toBe('Guest');
    for (const e of ['priya.sharma@example.in', 'x.y.z@corp.example']) expect(displayNameFromEmail(e)).not.toContain('@');
  });

  it('cleans typed names: no emails, control characters or markup, capped length', () => {
    expect(cleanDisplayName('  Asha  K ')).toBe('Asha K');
    expect(cleanDisplayName('me asha@corp.in')).toBe('me');
    expect(cleanDisplayName('<b>x</b>\u0000')).toBe('b x /b');
    expect(cleanDisplayName('   ')).toBeNull();
    expect(cleanDisplayName('a'.repeat(80))).toHaveLength(24);
  });

  it('numbers duplicates', () => {
    expect(uniqueName('Priya', ['Rahul'])).toBe('Priya');
    expect(uniqueName('Priya', ['priya'])).toBe('Priya 2');
    expect(uniqueName('Priya', ['Priya', 'Priya 2'])).toBe('Priya 3');
  });
});
