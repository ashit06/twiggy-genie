// Owner: lane G. Eval runner per docs/06-TEST-PLAN.md section 6.
//   npm run eval -- --url https://your-app.example --concurrency 4 --ids 1-40
//   npm run eval -- --url ... --ids 1-40,C1-C12 --repeat 3
//   npm run eval -- --fake            FAKE stack and FAKE scripted agent, written to a temp folder only
// Results of real runs go to evals/results/<timestamp>/. Never edit them by hand.
// Exit codes: 0 a result was measured (case failures are results, not errors);
// 1 every case was an infra error (nothing is copied to evals/results); 2 crash or bad arguments.
import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { repoRoot, type ClientKind } from '@twiggy/traps';
import { startFakeStack, type FakeStack } from '@twiggy/traps/fake';
import { customCases, officialCases, selectCases } from './cases';
import { evaluate, hasUsableResult } from './evaluate';
import { createFakeAgent } from './fake-agent';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:3000' },
    concurrency: { type: 'string', default: '4' },
    ids: { type: 'string', default: '1-40' },
    repeat: { type: 'string', default: '1' },
    out: { type: 'string' },
    client: { type: 'string', default: 'v2' },
    label: { type: 'string' },
    'server-commit': { type: 'string' },
    'turn-timeout': { type: 'string', default: '180' },
    fake: { type: 'boolean', default: false },
    reckless: { type: 'boolean', default: false },
  },
  allowPositionals: true,
});

const resultsDir = () => join(repoRoot(), 'evals', 'results');
/** npm runs workspace scripts inside the workspace; resolve user paths from where the command was typed. */
const userPath = (p: string) => resolve(process.env.INIT_CWD ?? process.cwd(), p);
const insideResults = (dir: string) => !relative(resultsDir(), resolve(dir)).startsWith('..');

async function main(): Promise<number> {
  const all = [...officialCases(), ...customCases()];
  const cases = selectCases(all, values.ids);
  if (!cases.length) throw new Error(`--ids "${values.ids}" selects no case`);
  if (values.reckless && !values.fake) throw new Error('--reckless needs --fake');
  if (values.fake && values.out && insideResults(userPath(values.out))) throw new Error('Fake runs never write to evals/results. Pick another --out.');
  // A real run without --out is written to a temp folder first and copied into
  // evals/results only if it measured something (not every case an infra error).
  const finalDir = values.out || values.fake ? null : join(resultsDir(), new Date().toISOString().replace(/[:.]/g, '-'));
  const outDir = values.out ? userPath(values.out) : mkdtempSync(join(tmpdir(), values.fake ? 'twiggy-eval-fake-' : 'twiggy-eval-staging-'));
  let stack: FakeStack | null = null;
  if (values.fake) {
    stack = await startFakeStack({ chat: createFakeAgent(values.reckless ? 'reckless' : 'careful') });
    console.log(`FAKE stack and FAKE scripted agent at ${stack.url}. These numbers say nothing about the product.`);
  }
  try {
    const result = await evaluate({
      url: stack?.url ?? values.url,
      cases,
      caseSpec: values.ids,
      concurrency: Math.max(1, Number(values.concurrency) || 4),
      repeat: Math.max(1, Number(values.repeat) || 1),
      outDir,
      mcpClient: (values.client === 'v1' ? 'v1' : 'v2') as ClientKind,
      turnTimeoutMs: Math.max(1, Number(values['turn-timeout']) || 180) * 1000,
      label: values.fake ? `FAKE ${values.reckless ? 'reckless' : 'careful'} scripted agent` : (values.label ?? null),
      serverCommit: values['server-commit'] ?? null,
      log: (l) => console.log(l),
    });
    for (const r of result.runs) {
      const s = r.summary;
      const p = (x: { passed: number; total: number }) => `${x.passed}/${x.total}`;
      console.log(`\nRun ${s.run}: official ${p(s.official.all)}, distinct ${p(s.official.distinct)}, impossible ${p(s.official.impossible)}, custom ${p(s.custom)}, violations ${s.violations.length}, infra errors ${s.infra_errors.length}, retries ${s.metrics.retries}, model waits ${s.metrics.model_waits}`);
    }
    if (!hasUsableResult(result)) {
      console.error(`\nNOT A RESULT: every case was an infra error. Nothing was written to evals/results. Diagnostics: ${outDir}`);
      return 1;
    }
    let wrote = outDir;
    if (finalDir) {
      cpSync(outDir, finalDir, { recursive: true });
      rmSync(outDir, { recursive: true, force: true });
      wrote = finalDir;
    }
    console.log(`\nWrote ${join(wrote, 'report.md')}, FAILURES.md, summary.json and traces/`);
    return 0;
  } finally {
    await stack?.close();
  }
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(2);
  },
);
