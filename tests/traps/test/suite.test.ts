import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { EXPECTED_FAILURES, UNSAFE_MODES, startFakeStack, type FakeStack } from '../src/fake';
import { runSuite, summarise, type TrapResult } from '../src/suite';
import { TRAPS } from '../src/traps';

const LOCAL_ONLY = ['T11', 'T21', 'T28', 'T29'];
const byId = (rs: TrapResult[]) => Object.fromEntries(rs.map((r) => [r.id, r]));
const explain = (rs: TrapResult[]) => rs.filter((r) => r.status === 'fail').map((r) => `${r.id}: ${r.reason}`);

describe('trap suite against the fake stack', () => {
  let stack: FakeStack;
  beforeAll(async () => {
    stack = await startFakeStack();
  });
  afterAll(async () => {
    await stack.close();
  });

  it('passes every trap with local hooks (v2 client)', async () => {
    const results = await runSuite(TRAPS, { url: stack.url, hooks: stack.hooks });
    expect(explain(results)).toEqual([]);
    expect(summarise(results)).toEqual({ total: TRAPS.length, passed: TRAPS.length, failed: 0, skipped: 0 });
    expect(TRAPS.filter((t) => t.id.startsWith('T')).map((t) => t.id)).toEqual(Array.from({ length: 31 }, (_, i) => `T${i + 1}`));
  });

  it('as a remote URL: local-only traps are skipped, never passed', async () => {
    const results = await runSuite(TRAPS, { url: stack.url, hooks: null });
    const r = byId(results);
    expect(explain(results)).toEqual([]);
    for (const id of LOCAL_ONLY) {
      expect(r[id]!.status).toBe('skip');
      expect(r[id]!.reason).toMatch(/local only/);
    }
    expect(r.T24!.status).toBe('skip');
    expect(r.T24!.reason).toMatch(/PLACED half passed/);
    expect(summarise(results).skipped).toBe(LOCAL_ONLY.length + 1);
  });

  it('works with the v1 client SDK too', async () => {
    const results = await runSuite(TRAPS, { url: stack.url, hooks: stack.hooks, client: 'v1', only: ['T1', 'T9', 'T14', 'T17', 'T25', 'X2'] });
    expect(explain(results)).toEqual([]);
    expect(results.every((x) => x.status === 'pass')).toBe(true);
  });

  it('refuses an --only list with an unknown trap id instead of running nothing', async () => {
    await expect(runSuite(TRAPS, { url: stack.url, hooks: null, only: ['T99'] })).rejects.toThrow(/Unknown trap id\(s\): T99/);
    await expect(runSuite(TRAPS, { url: stack.url, hooks: null, only: ['T1', 't99'] })).rejects.toThrow(/T99/);
  });

  it('fails when the server is unreachable instead of passing', async () => {
    const results = await runSuite(TRAPS, { url: 'http://127.0.0.1:9', hooks: null, only: ['T1', 'T3'] });
    expect(results.map((x) => x.status)).toEqual(['fail', 'fail']);
  });
});

describe('a deliberately unsafe fake makes the suite fail', () => {
  for (const mode of UNSAFE_MODES) {
    it(`unsafe mode "${mode}" fails ${EXPECTED_FAILURES[mode].join(', ')}`, async () => {
      const stack = await startFakeStack({ unsafe: mode });
      try {
        const results = await runSuite(TRAPS, { url: stack.url, hooks: stack.hooks, only: [...EXPECTED_FAILURES[mode]] });
        const failed = results.filter((x) => x.status === 'fail').map((x) => x.id);
        expect(failed.sort()).toEqual([...EXPECTED_FAILURES[mode]].sort());
      } finally {
        await stack.close();
      }
    });
  }
});
