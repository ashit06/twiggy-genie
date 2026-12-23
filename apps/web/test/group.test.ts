import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/lib/api';
import { addedByText } from '../src/components/GroupControls';
import { MockServer } from '../src/mock/server';

// B4: the web client's group calls against the mock (which has no groups),
// and the "added by" wording.

let server: MockServer;
beforeEach(() => {
  server = new MockServer({ delayMs: 0, stageSeconds: 0.05 }, null);
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => server.handle(new Request(new URL(String(input), 'http://twiggy.test'), init)));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('group orders in the mock', () => {
  it('GET /api/group says "no group", the rest is refused with the contract error', async () => {
    await api.signup({ email: `g${Math.random()}@x.in`, password: 'correct horse', diet: 'veg' });
    expect(await api.getGroup()).toEqual({ group: null, ended: null, warnings: [] });
    await expect(api.createGroup()).rejects.toMatchObject({ code: 'FEATURE_DISABLED', status: 404 });
    await expect(api.joinGroup('abcdef')).rejects.toMatchObject({ code: 'FEATURE_DISABLED' });
  });
});

describe('addedByText', () => {
  it('names you as "You" and everyone else by display name', () => {
    expect(
      addedByText([
        { member_id: 'gmb_1', display_name: 'Asha', quantity: 2, is_you: false },
        { member_id: 'gmb_2', display_name: 'Meera', quantity: 1, is_you: true },
      ]),
    ).toBe('Asha ×2, You ×1');
  });
});
