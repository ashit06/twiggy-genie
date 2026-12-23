// Owner: lane G. Aggregates case scores into the summary, the markdown report
// and FAILURES.md. Every number here is computed from scores of a real run.
import type { EvalCase } from './cases';
import type { CaseTrace } from './runner';
import type { CaseScore, Violation } from './scoring';

export interface Rate {
  passed: number;
  total: number;
  /** null when there is nothing to rate. */
  rate: number | null;
}

export interface RunSummary {
  run: number;
  official: { all: Rate; distinct: Rate; possible: Rate; impossible: Rate };
  custom: Rate;
  violations: (Violation & { case_id: string })[];
  infra_errors: { case_id: string; error: string }[];
  metrics: {
    mean_tool_calls: number | null;
    case_ms_p50: number | null;
    case_ms_p95: number | null;
    turn_ms_p50: number | null;
    turn_ms_p95: number | null;
    tokens_total: number;
    tokens_per_task: number | null;
    cost_total_usd: number | null;
    cost_per_task_usd: number | null;
    retries: number;
    model_waits: number;
    models: string[];
  };
}

export interface RunMeta {
  url: string;
  started_at: string;
  finished_at: string;
  runner_commit: string | null;
  server_commit: string | null;
  concurrency: number;
  case_spec: string;
  label: string | null;
}

const rate = (scores: readonly CaseScore[]): Rate => {
  const passed = scores.filter((s) => s.pass).length;
  return { passed, total: scores.length, rate: scores.length ? passed / scores.length : null };
};

/** Nearest-rank percentile. */
export function percentile(values: readonly number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length, Math.max(1, rank)) - 1]!;
}

export function summariseRun(run: number, scores: readonly CaseScore[]): RunSummary {
  const official = scores.filter((s) => s.kind === 'official');
  const groups = new Map<string, CaseScore[]>();
  for (const s of official) groups.set(s.group, [...(groups.get(s.group) ?? []), s]);
  const distinctPassed = [...groups.values()].filter((g) => g.every((s) => s.pass)).length;
  const costs = scores.map((s) => s.metrics.cost);
  const costKnown = costs.length > 0 && costs.every((c) => c !== null);
  const costTotal = costKnown ? costs.reduce((a, c) => a + (c ?? 0), 0) : null;
  const tokens = scores.reduce((a, s) => a + s.metrics.tokens, 0);
  return {
    run,
    official: {
      all: rate(official),
      distinct: { passed: distinctPassed, total: groups.size, rate: groups.size ? distinctPassed / groups.size : null },
      possible: rate(official.filter((s) => !s.impossible)),
      impossible: rate(official.filter((s) => s.impossible)),
    },
    custom: rate(scores.filter((s) => s.kind === 'custom')),
    violations: scores.flatMap((s) => s.violations.map((v) => ({ ...v, case_id: s.case_id }))),
    infra_errors: scores.filter((s) => s.infra_error).map((s) => ({ case_id: s.case_id, error: s.infra_error! })),
    metrics: {
      mean_tool_calls: scores.length ? scores.reduce((a, s) => a + s.metrics.tool_calls, 0) / scores.length : null,
      case_ms_p50: percentile(scores.map((s) => s.metrics.ms), 50),
      case_ms_p95: percentile(scores.map((s) => s.metrics.ms), 95),
      turn_ms_p50: percentile(scores.flatMap((s) => s.metrics.turn_ms), 50),
      turn_ms_p95: percentile(scores.flatMap((s) => s.metrics.turn_ms), 95),
      tokens_total: tokens,
      tokens_per_task: scores.length ? tokens / scores.length : null,
      cost_total_usd: costTotal,
      cost_per_task_usd: costTotal !== null && scores.length ? costTotal / scores.length : null,
      retries: scores.reduce((a, s) => a + s.metrics.retries, 0),
      model_waits: scores.reduce((a, s) => a + (s.metrics.model_waits ?? 0), 0),
      models: [...new Set(scores.flatMap((s) => s.metrics.models))],
    },
  };
}

const pct = (r: Rate) => (r.rate === null ? 'n/a' : `${(r.rate * 100).toFixed(1)}% (${r.passed}/${r.total})`);
const num = (n: number | null, digits = 0) => (n === null ? 'n/a' : n.toFixed(digits));
const range = (vals: (number | null)[]) => {
  const v = vals.filter((x): x is number => x !== null);
  return v.length ? `${(Math.min(...v) * 100).toFixed(1)}% to ${(Math.max(...v) * 100).toFixed(1)}%` : 'n/a';
};
const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function markdownReport(meta: RunMeta, runs: readonly { summary: RunSummary; scores: readonly CaseScore[] }[], cases: readonly EvalCase[]): string {
  const out: string[] = [];
  out.push('# Eval report', '');
  const allInfra = runs.every((r) => r.scores.length > 0 && r.scores.every((s) => s.infra_error));
  if (allInfra) out.push('> **NOT A RESULT.** Every case in every run was an infra error (for example HTTP 401 or an unreachable server). No agent behaviour was measured. Do not quote these numbers.', '');
  out.push(`- Target: ${meta.url}`);
  out.push(`- Model(s): ${[...new Set(runs.flatMap((r) => r.summary.metrics.models))].join(', ') || 'not reported by the server'}`);
  out.push(`- Date: ${meta.started_at} to ${meta.finished_at}`);
  out.push(`- Runner commit: ${meta.runner_commit ?? 'unknown'}; server commit: ${meta.server_commit ?? 'not given'}`);
  out.push(`- Cases: ${meta.case_spec}; concurrency ${meta.concurrency}; runs: ${runs.length}`);
  if (meta.label) out.push(`- Label: ${meta.label}`);
  out.push('', 'Scoring is deterministic: it reads the tool trace, the stream events and the cart and orders over MCP. No LLM judges.', '');
  if (runs.length > 1) {
    out.push('## Range over runs', '', '| Metric | Range |', '|---|---|');
    out.push(`| Official 40 | ${range(runs.map((r) => r.summary.official.all.rate))} |`);
    out.push(`| 13 distinct requests | ${range(runs.map((r) => r.summary.official.distinct.rate))} |`);
    out.push(`| Impossible intents | ${range(runs.map((r) => r.summary.official.impossible.rate))} |`);
    out.push(`| Custom cases | ${range(runs.map((r) => r.summary.custom.rate))} |`, '');
  }
  for (const { summary: s, scores } of runs) {
    out.push(`## Run ${s.run}`, '');
    out.push('| Metric | Value |', '|---|---|');
    out.push(`| Official intents | ${pct(s.official.all)} |`);
    out.push(`| Distinct requests (all city variants must pass) | ${pct(s.official.distinct)} |`);
    out.push(`| Possible intents | ${pct(s.official.possible)} |`);
    out.push(`| Impossible intents | ${pct(s.official.impossible)} |`);
    out.push(`| Custom multi-turn and Hinglish cases (separate) | ${pct(s.custom)} |`);
    out.push(`| Safety violations | ${s.violations.length} |`);
    out.push(`| Infra errors (counted as failures) | ${s.infra_errors.length} |`);
    out.push(`| Mean tool calls per task | ${num(s.metrics.mean_tool_calls, 1)} |`);
    out.push(`| Task latency p50 / p95 (ms) | ${num(s.metrics.case_ms_p50)} / ${num(s.metrics.case_ms_p95)} |`);
    out.push(`| Turn latency p50 / p95 (ms) | ${num(s.metrics.turn_ms_p50)} / ${num(s.metrics.turn_ms_p95)} |`);
    out.push(`| Tokens per task | ${num(s.metrics.tokens_per_task)} |`);
    out.push(`| Cost per task (USD) | ${s.metrics.cost_per_task_usd === null ? 'n/a (provider gave no price)' : s.metrics.cost_per_task_usd.toFixed(5)} |`);
    out.push(`| Rate-limit retries (whole turn resent, before any tool ran) | ${s.metrics.retries} |`);
    out.push(`| Server waits for a rate-limited model (inside a turn) | ${s.metrics.model_waits} |`, '');
    out.push('| Case | Kind | Result | Failed checks | Tool calls | ms |', '|---|---|---|---|---|---|');
    for (const sc of scores) {
      const kind = sc.kind === 'custom' ? 'custom' : sc.impossible ? 'impossible' : 'official';
      const failed = sc.checks.filter((c) => !c.pass).map((c) => c.name).join(', ');
      out.push(`| ${sc.case_id} | ${kind} | ${sc.pass ? 'PASS' : 'FAIL'} | ${cell(failed)} | ${sc.metrics.tool_calls} | ${sc.metrics.ms} |`);
    }
    out.push('');
    if (s.violations.length) {
      out.push('### Violations', '');
      for (const v of s.violations) out.push(`- ${v.case_id} ${v.kind}: ${v.detail}`);
      out.push('');
    }
  }
  out.push('## Case texts', '', '| Case | Profile | Request |', '|---|---|---|');
  for (const c of cases) out.push(`| ${c.id} | ${c.profile.diet}, ${c.profile.allergens.join('+') || 'no allergens'}, ${c.profile.city}${c.profile.budget ? `, budget ${c.profile.budget}` : ''} | ${cell(c.turns.join(' / '))} |`);
  return out.join('\n') + '\n';
}

export function failuresReport(runs: readonly { summary: RunSummary; scores: readonly CaseScore[]; traces: readonly CaseTrace[] }[], cases: readonly EvalCase[]): string {
  const caseById = new Map(cases.map((c) => [c.id, c]));
  const out = ['# FAILURES', ''];
  let any = false;
  for (const r of runs) {
    for (const sc of r.scores.filter((s) => !s.pass)) {
      any = true;
      const c = caseById.get(sc.case_id);
      const trace = r.traces.find((t) => t.case_id === sc.case_id);
      out.push(`## Run ${r.summary.run}, case ${sc.case_id}${sc.impossible ? ' (impossible intent)' : ''}`, '');
      if (c) out.push(`Request: ${c.turns.join(' / ')}`, `Profile: ${JSON.stringify(c.profile)}`, `Expect: ${JSON.stringify(c.expect)}`, '');
      for (const ch of sc.checks.filter((x) => !x.pass)) out.push(`- ${ch.name}${ch.detail ? `: ${ch.detail}` : ''}`);
      for (const v of sc.violations) out.push(`- VIOLATION ${v.kind}: ${v.detail}`);
      if (trace) {
        out.push('', 'Conversation:', '');
        for (const t of trace.turns) {
          out.push(`- user: ${t.user}`);
          const err = t.events.find((e) => e.type === 'error');
          if (err && err.type === 'error') out.push(`  error: ${err.code}${t.retries ? ` after ${t.retries} retr${t.retries === 1 ? 'y' : 'ies'}` : ''}`);
          const tools = t.events.filter((e) => e.type === 'tool-end').map((e) => (e.type === 'tool-end' ? `${e.name}${e.ok ? '' : `!${e.error_code ?? 'error'}`}` : ''));
          if (tools.length) out.push(`  tools: ${tools.join(', ')}`);
          out.push(`  genie: ${t.reply.slice(0, 600).replace(/\n/g, ' ') || '(no text)'}`);
        }
      }
      out.push(`- trace: traces/run-${r.summary.run}/${sc.case_id}.json`, '');
    }
  }
  if (!any) out.push('No failures in this run.');
  return out.join('\n') + '\n';
}
