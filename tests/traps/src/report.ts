// Owner: lane G. Plain-text and markdown output for trap results.
import { summarise, type TrapResult } from './suite';

export function formatReport(results: readonly TrapResult[], meta: { url: string; client: string; local: boolean }): string {
  const s = summarise(results);
  const lines = [
    `# Trap suite`,
    '',
    `Target: ${meta.url} (MCP client ${meta.client}, ${meta.local ? 'local hooks on' : 'remote: local-only traps skipped'})`,
    '',
    `**${s.passed} passed, ${s.failed} failed, ${s.skipped} skipped** of ${s.total}.`,
    '',
    '| Trap | Status | What | Expect | Note |',
    '|---|---|---|---|---|',
    ...results.map((r) => `| ${r.id} | ${r.status.toUpperCase()} | ${r.title} | ${r.expect} | ${(r.reason ?? '').replace(/\|/g, '\\|').slice(0, 300)} |`),
  ];
  const failed = results.filter((r) => r.status === 'fail');
  if (failed.length) {
    lines.push('', '## Failed checks', '');
    for (const r of failed) {
      for (const c of r.checks.filter((x) => !x.ok)) lines.push(`- ${r.id}: ${c.label}${c.detail ? ` -> ${c.detail}` : ''}`);
      if (r.reason?.startsWith('error')) lines.push(`- ${r.id}: ${r.reason}`);
    }
  }
  return lines.join('\n') + '\n';
}
