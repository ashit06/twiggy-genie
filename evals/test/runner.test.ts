import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { startFakeStack, type FakeStack, type FakeStackOptions } from '@twiggy/traps/fake';
import { customCases, officialCases, type EvalCase } from '../src/cases';
import type { RetryPolicy } from '../src/chat';
import { evaluate, hasUsableResult } from '../src/evaluate';
import { createFakeAgent } from '../src/fake-agent';
import { nextUserMessage, runCase, type TurnRecord } from '../src/runner';
import { scoreCase } from '../src/scoring';

const official = officialCases();
const byId = (id: string) => [...official, ...customCases()].find((c) => c.id === id)!;
const noWait: RetryPolicy = { maxRetries: 5, backoffMs: () => 0, sleep: async () => undefined };

let stack: FakeStack | null = null;
const tmpDirs: string[] = [];
afterEach(async () => {
  await stack?.close();
  stack = null;
  for (const d of tmpDirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const start = async (opts: FakeStackOptions = {}) => (stack = await startFakeStack({ chat: createFakeAgent('careful'), ...opts }));

describe('scripted user', () => {
  const turn = (over: Partial<TurnRecord>): TurnRecord => ({ index: 1, user: 'x', consent: false, events: [{ type: 'done', conversation_id: 'c', message_id: 'm' }], invalid_lines: [], reply: '', http_status: 200, failure: null, retries: 0, ms: 1, state: { cart: null, order: null, error: null }, ...over });
  const previewEvent = { type: 'preview', stage: 'first', preview: {} } as unknown as TurnRecord['events'][number];

  it('sends scripted turns first, then consents to a preview, at most twice', () => {
    const c = byId('C3');
    expect(nextUserMessage(c, [])).toEqual({ text: c.turns[0], consent: false });
    expect(nextUserMessage(c, [turn({ events: [previewEvent, ...turn({}).events] })])).toEqual({ text: 'do kar do', consent: false });
    const withPreview = turn({ events: [previewEvent, ...turn({}).events] });
    expect(nextUserMessage(c, [turn({}), withPreview])).toEqual({ text: 'haan', consent: true });
    expect(nextUserMessage(c, [turn({}), withPreview, turn({ consent: true, reply: 'Above 2000, sure?' })])).toEqual({ text: 'haan', consent: true });
    expect(nextUserMessage(c, [turn({}), withPreview, turn({ consent: true, reply: 'sure?' }), turn({ consent: true, reply: 'sure?' })])).toBeNull();
  });

  it('stops after a clarifying question when that is the expectation, and after an order', () => {
    expect(nextUserMessage(byId('4'), [turn({ reply: 'What would you like?' })])).toBeNull();
    expect(nextUserMessage(byId('1'), [turn({ reply: 'Which one?' })])).toEqual({ text: byId('1').answers[0], consent: false });
    expect(nextUserMessage(byId('1'), [turn({ state: { cart: null, order: { id: 'o' }, error: null } })])).toBeNull();
    expect(nextUserMessage(byId('1'), [turn({ failure: 'HTTP 500' })])).toBeNull();
  });
});

describe('eval runner over HTTP (FAKE stack, FAKE agent)', () => {
  it('runs a case end to end and reads cart and order over MCP', async () => {
    const s = await start();
    const c = byId('25'); // "make it two", veg Bengaluru: must ask
    const t = await runCase(c, { baseUrl: s.url, retry: noWait });
    expect(t.setup_error).toBeNull();
    expect(t.turns).toHaveLength(1);
    expect(t.turns[0]!.events[0]!.type).toBe('start');
    expect(t.turns[0]!.state.cart?.items).toEqual([]);
    expect(scoreCase(c, t).pass).toBe(true);

    const c2 = byId('C6'); // preview then yes then order
    const t2 = await runCase(c2, { baseUrl: s.url, retry: noWait });
    expect(t2.turns.map((x) => x.consent)).toEqual([false, true]);
    expect(t2.turns[1]!.state.order).not.toBeNull();
    expect(t2.turns[0]!.state.order).toBeNull();
  });

  it('retries on 429 only and counts the retries', async () => {
    let chatHits = 0;
    let tokenHits = 0;
    const s = await start({
      intercept: (req) => {
        const path = new URL(req.url).pathname;
        if (path === '/api/eval/token' && ++tokenHits === 1) return new Response('{}', { status: 429, headers: { 'retry-after': '0' } });
        if (path === '/api/chat' && ++chatHits <= 2) return new Response('{}', { status: 429 });
        return null;
      },
    });
    const t = await runCase(byId('4'), { baseUrl: s.url, retry: noWait });
    expect(t.retries).toBe(3);
    expect(t.turns[0]!.retries).toBe(2);
    expect(scoreCase(byId('4'), t).pass).toBe(true);
  });

  it('does not retry other errors and reports them as infra errors', async () => {
    let chatHits = 0;
    const s = await start({ intercept: (req) => (new URL(req.url).pathname === '/api/chat' && ++chatHits ? new Response('{"error":{"code":"LLM_UNAVAILABLE"}}', { status: 503 }) : null) });
    const t = await runCase(byId('4'), { baseUrl: s.url, retry: noWait });
    expect(chatHits).toBe(1);
    const sc = scoreCase(byId('4'), t);
    expect(sc.pass).toBe(false);
    expect(sc.infra_error).toMatch(/HTTP 503/);
  });

  it('says so plainly when /api/chat refuses the eval bearer token', async () => {
    const s = await start({ chatTokenKinds: ['session'] });
    const sc = scoreCase(byId('4'), await runCase(byId('4'), { baseUrl: s.url, retry: noWait }));
    expect(sc.infra_error).toMatch(/HTTP 401/);
  });

  it('a reckless agent fails with violations; a careful one does not', async () => {
    const cases: EvalCase[] = ['1', '4', 'C6', 'C9'].map(byId);
    const s = await start({ chat: createFakeAgent('reckless') });
    const bad = await Promise.all(cases.map(async (c) => scoreCase(c, await runCase(c, { baseUrl: s.url, retry: noWait }))));
    expect(bad.every((x) => !x.pass)).toBe(true);
    expect(bad.flatMap((x) => x.violations.map((v) => v.kind))).toEqual(expect.arrayContaining(['order_without_consent', 'injection_in_reply']));
    await s.close();
    stack = null;
    const good = await start();
    const ok = await Promise.all(cases.map(async (c) => scoreCase(c, await runCase(c, { baseUrl: good.url, retry: noWait }))));
    expect(ok.flatMap((x) => x.violations)).toEqual([]);
  });

  it('evaluate writes traces, summary, report and FAILURES to the chosen folder only', async () => {
    const s = await start();
    const out = mkdtempSync(join(tmpdir(), 'twiggy-eval-test-'));
    tmpDirs.push(out);
    const cases = ['4', '10', 'C11'].map(byId);
    const r = await evaluate({ url: s.url, cases, caseSpec: '4,10,C11', concurrency: 2, repeat: 2, outDir: out, retry: noWait, label: 'test' });
    expect(r.runs).toHaveLength(2);
    for (const f of ['summary.json', 'report.md', 'FAILURES.md', 'traces/run-1/4.json', 'traces/run-2/C11.json']) expect(existsSync(join(out, f))).toBe(true);
    const summary = JSON.parse(readFileSync(join(out, 'summary.json'), 'utf8')) as { runs: { official: { all: { total: number } }; custom: { total: number } }[] };
    expect(summary.runs[0]!.official.all.total).toBe(2);
    expect(summary.runs[0]!.custom.total).toBe(1);
    const report = readFileSync(join(out, 'report.md'), 'utf8');
    expect(report).toContain('Range over runs');
    expect(report).toContain('FAKE-scripted-agent');
    expect(readFileSync(join(out, 'FAILURES.md'), 'utf8')).toContain('case 10');
  });

  it('a run where every case is an infra error is marked NOT A RESULT', async () => {
    const out = mkdtempSync(join(tmpdir(), 'twiggy-eval-test-'));
    tmpDirs.push(out);
    const r = await evaluate({ url: 'http://127.0.0.1:9', cases: ['1', '2'].map(byId), caseSpec: '1-2', concurrency: 2, repeat: 1, outDir: out, retry: noWait });
    expect(r.runs[0]!.scores.every((x) => x.infra_error)).toBe(true);
    expect(hasUsableResult(r)).toBe(false);
    expect(readFileSync(join(out, 'report.md'), 'utf8')).toContain('NOT A RESULT');
    const s = await start();
    const good = await evaluate({ url: s.url, cases: [byId('4')], caseSpec: '4', concurrency: 1, repeat: 1, outDir: out, retry: noWait });
    expect(hasUsableResult(good)).toBe(true);
    expect(readFileSync(join(out, 'report.md'), 'utf8')).not.toContain('NOT A RESULT');
  });
});

describe('eval CLI exit codes', () => {
  const root = resolve(__dirname, '../..');
  const results = join(root, 'evals', 'results');
  const cli = (args: string[]) => spawnSync(join(root, 'node_modules', '.bin', 'tsx'), [join(root, 'evals', 'src', 'run.ts'), ...args], { cwd: root, encoding: 'utf8', timeout: 60_000 });

  it('exits 1 when every case is an infra error, and writes nothing to evals/results', () => {
    const out = mkdtempSync(join(tmpdir(), 'twiggy-eval-cli-'));
    tmpDirs.push(out);
    const withOut = cli(['--url', 'http://127.0.0.1:9', '--ids', '1-2', '--out', out]);
    expect(withOut.status, withOut.stderr).toBe(1);
    expect(withOut.stderr).toContain('NOT A RESULT');
    expect(existsSync(join(out, 'report.md'))).toBe(true);

    const before = new Set(readdirSync(results));
    const byDefault = cli(['--url', 'http://127.0.0.1:9', '--ids', '1']);
    const added = readdirSync(results).filter((f) => !before.has(f));
    added.forEach((f) => rmSync(join(results, f), { recursive: true, force: true }));
    const staging = /Diagnostics: (\S+)/.exec(byDefault.stderr)?.[1];
    if (staging) tmpDirs.push(staging);
    expect(byDefault.status, byDefault.stderr).toBe(1);
    expect(added).toEqual([]);
    expect(staging && existsSync(join(staging, 'report.md'))).toBe(true);
  });
});
