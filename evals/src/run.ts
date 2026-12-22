// Owner: lane G. Eval runner per docs/06-TEST-PLAN.md section 6.
// Phase 0 stub: parses arguments and exits 0 without running anything.
// Never write invented numbers to results/: they come only from a real run.
import { parseArgs } from 'node:util';

const { values } = parseArgs({
  options: {
    url: { type: 'string', default: 'http://localhost:3000' },
    concurrency: { type: 'string', default: '4' },
    ids: { type: 'string', default: '1-40' },
  },
  allowPositionals: true,
});

console.log(`eval: not implemented yet (lane G). Would run intents ${values.ids} against ${values.url} with concurrency ${values.concurrency}.`);
