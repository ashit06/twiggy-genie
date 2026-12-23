// Guards on .github/workflows/ci.yml so that a green CI means what it claims:
// browser tests really ran, the trap runner really can fail, and the traps and
// container jobs exercise the same SERVICES=real mode that render.yaml deploys.
// Run with: node --test ".github/tests/*.test.mjs"
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const ci = readFileSync(`${root}.github/workflows/ci.yml`, 'utf8');
const render = readFileSync(`${root}render.yaml`, 'utf8');

/** Text of one job under `jobs:` (from its 2-space key to the next job key). */
function job(name) {
  const lines = ci.split('\n');
  const start = lines.indexOf(`  ${name}:`);
  assert.notEqual(start, -1, `job ${name} not found in ci.yml`);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^ {2}[A-Za-z0-9_-]+:\s*$/.test(lines[i]) || /^\S/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join('\n');
}

test('e2e fails, not warns, when the Playwright config is missing', () => {
  const e2e = job('e2e');
  assert.doesNotMatch(e2e, /::warning::/, 'a missing config must not pass with a warning');
  assert.doesNotMatch(e2e, /if:\s*hashFiles\('apps\/web\/playwright\.config/, 'Playwright steps must not be skippable');
  assert.match(e2e, /playwright\.config\.\*[\s\S]*::error::[\s\S]*exit 1/, 'missing config must exit 1');
  assert.match(e2e, /npx playwright test --config apps\/web/);
  assert.doesNotMatch(e2e, /--pass-with-no-tests/, 'zero browser tests must fail the job');
});

test('traps job checks that the trap runner exits non-zero when traps fail', () => {
  const traps = job('traps');
  // An unreachable server makes every trap fail; the runner must report that.
  assert.match(traps, /if npm run test:traps -- --url http:\/\/127\.0\.0\.1:9\b[^\n]*; then[\s\S]*?exit 1/);
});

test('traps job runs the server with SERVICES=real and proves it', () => {
  const traps = job('traps');
  assert.match(traps, /^\s+SERVICES: real\s*$/m, 'traps env must set SERVICES: real');
  assert.match(traps, /grep -q 'real services' server\.log/, 'must check the server is not on fakes');
});

test('docker job starts the container with SERVICES=real and proves it', () => {
  const docker = job('docker');
  const runLine = docker.split('\n').find((l) => l.includes('docker run -d'));
  assert.ok(runLine, 'docker run -d not found');
  assert.match(runLine, /-e SERVICES=real\b/);
  assert.match(docker, /docker logs twiggy 2>&1 \| grep -q 'real services'/);
});

test('render.yaml deploys the same SERVICES mode CI tests', () => {
  assert.match(render, /- key: SERVICES\s*\n\s*value: real\b/);
});
