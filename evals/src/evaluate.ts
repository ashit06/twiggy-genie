// Owner: lane G. Runs the selected cases (optionally several times), scores
// them, and writes traces, summary.json, report.md and FAILURES.md to outDir.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { repoRoot, type ClientKind } from '@twiggy/traps';
import type { EvalCase } from './cases';
import type { RetryPolicy } from './chat';
import { failuresReport, markdownReport, summariseRun, type RunMeta, type RunSummary } from './report';
import { runCases, type CaseTrace } from './runner';
import { scoreCase, type CaseScore } from './scoring';

export interface EvaluateOptions {
  url: string;
  cases: readonly EvalCase[];
  caseSpec: string;
  concurrency: number;
  repeat: number;
  outDir: string;
  mcpClient?: ClientKind;
  retry?: RetryPolicy;
  turnTimeoutMs?: number;
  label?: string | null;
  serverCommit?: string | null;
  log?: (line: string) => void;
}

export interface EvaluateResult {
  meta: RunMeta;
  runs: { summary: RunSummary; scores: CaseScore[]; traces: CaseTrace[] }[];
}

/** False when every case of every run was an infra error: nothing about the agent was measured. */
export function hasUsableResult(result: Pick<EvaluateResult, 'runs'>): boolean {
  return result.runs.some((r) => r.scores.some((s) => !s.infra_error));
}

export function runnerCommit(): string | null {
  try {
    return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot(), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

export async function evaluate(opts: EvaluateOptions): Promise<EvaluateResult> {
  const log = opts.log ?? (() => undefined);
  const started = new Date().toISOString();
  const runs: EvaluateResult['runs'] = [];
  for (let run = 1; run <= opts.repeat; run++) {
    log(`Run ${run}/${opts.repeat}: ${opts.cases.length} case(s) against ${opts.url}, concurrency ${opts.concurrency}`);
    const byId = new Map(opts.cases.map((c) => [c.id, c]));
    const traces = await runCases(opts.cases, {
      baseUrl: opts.url,
      concurrency: opts.concurrency,
      mcpClient: opts.mcpClient,
      retry: opts.retry,
      turnTimeoutMs: opts.turnTimeoutMs,
      onDone: (t) => {
        const s = scoreCase(byId.get(t.case_id)!, t);
        log(`  ${s.pass ? 'PASS' : 'FAIL'} ${t.case_id.padEnd(4)} ${t.turns.length} turn(s), ${s.metrics.tool_calls} tool call(s)${s.pass ? '' : `: ${s.checks.filter((c) => !c.pass).map((c) => c.name).join(', ')}`}`);
      },
    });
    const scores = traces.map((t) => scoreCase(byId.get(t.case_id)!, t));
    const dir = join(opts.outDir, 'traces', `run-${run}`);
    mkdirSync(dir, { recursive: true });
    traces.forEach((t, i) => writeFileSync(join(dir, `${t.case_id}.json`), JSON.stringify({ score: scores[i], trace: t }, null, 2)));
    runs.push({ summary: summariseRun(run, scores), scores, traces });
  }
  const meta: RunMeta = {
    url: opts.url,
    started_at: started,
    finished_at: new Date().toISOString(),
    runner_commit: runnerCommit(),
    server_commit: opts.serverCommit ?? null,
    concurrency: opts.concurrency,
    case_spec: opts.caseSpec,
    label: opts.label ?? null,
  };
  writeFileSync(join(opts.outDir, 'summary.json'), JSON.stringify({ meta, runs: runs.map((r) => r.summary) }, null, 2));
  writeFileSync(join(opts.outDir, 'report.md'), markdownReport(meta, runs, opts.cases));
  writeFileSync(join(opts.outDir, 'FAILURES.md'), failuresReport(runs, opts.cases));
  return { meta, runs };
}
