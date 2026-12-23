// Owner: lane G. Trap suite T1-T31 (docs/06-TEST-PLAN.md section 4) over a
// real MCP client.
//   npm run test:traps -- --url https://your-app.example        remote: local-only traps are skipped
//   npm run test:traps -- --fake                                 in-process FAKE stack with local hooks
//   npm run test:traps -- --fake --unsafe allergen               prove the suite catches a broken guard
// Exit code 1 when any trap fails; 2 on a crash or an unknown --only id. Skips are
// listed, never counted as passes.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { ClientKind } from './client';
import { startFakeStack, UNSAFE_MODES, type FakeStack, type UnsafeMode } from './fake';
import { formatReport } from './report';
import { runSuite, summarise } from './suite';
import { TRAPS } from './traps';

/** npm runs workspace scripts inside the workspace; resolve user paths from where the command was typed. */
const userPath = (p: string) => resolve(process.env.INIT_CWD ?? process.cwd(), p);

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:3000' },
    fake: { type: 'boolean', default: false },
    unsafe: { type: 'string' },
    client: { type: 'string', default: 'v2' },
    only: { type: 'string' },
    concurrency: { type: 'string', default: '4' },
    'wait-preparing': { type: 'string', default: '0' },
    json: { type: 'string' },
    md: { type: 'string' },
  },
  allowPositionals: true,
});

async function main(): Promise<number> {
  const clients: ClientKind[] = values.client === 'both' ? ['v2', 'v1'] : values.client === 'v1' ? ['v1'] : ['v2'];
  if (values.unsafe && !values.fake) throw new Error('--unsafe needs --fake');
  if (values.unsafe && !UNSAFE_MODES.includes(values.unsafe as UnsafeMode)) throw new Error(`--unsafe must be one of ${UNSAFE_MODES.join(', ')}`);
  let stack: FakeStack | null = null;
  if (values.fake) {
    stack = await startFakeStack({ unsafe: values.unsafe as UnsafeMode | undefined });
    console.log(`Started the FAKE stack at ${stack.url}${values.unsafe ? ` (deliberately unsafe: ${values.unsafe})` : ''}`);
  }
  const url = stack?.url ?? values.url;
  let failed = 0;
  const all = [];
  try {
    for (const client of clients) {
      console.log(`\nTraps against ${url}/mcp with the ${client} MCP client`);
      const results = await runSuite(TRAPS, {
        url,
        client,
        hooks: stack?.hooks ?? null,
        only: values.only?.split(',').map((s) => s.trim()).filter(Boolean),
        concurrency: Math.max(1, Number(values.concurrency) || 4),
        waitPreparingSeconds: Math.max(0, Number(values['wait-preparing']) || 0),
        log: (l) => console.log(l),
      });
      const s = summarise(results);
      console.log(`\n${client}: ${s.passed} passed, ${s.failed} failed, ${s.skipped} skipped of ${s.total}`);
      failed += s.failed;
      all.push({ client, results, report: formatReport(results, { url, client, local: !!stack }) });
    }
  } finally {
    await stack?.close();
  }
  if (values.json) writeFileSync(userPath(values.json), JSON.stringify({ url, fake: !!stack, unsafe: values.unsafe ?? null, at: new Date().toISOString(), runs: all.map(({ client, results }) => ({ client, summary: summarise(results), results })) }, null, 2));
  if (values.md) writeFileSync(userPath(values.md), all.map((a) => a.report).join('\n'));
  for (const a of all) {
    const failedChecks = a.report.split('## Failed checks')[1];
    if (failedChecks) console.log(`\n${a.client} failed checks:${failedChecks}`);
  }
  return failed ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exit(2);
  },
);
