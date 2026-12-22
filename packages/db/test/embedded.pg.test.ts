import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it, vi } from 'vitest';
import { postmasterPid, startEmbeddedPostgres } from '../src/testing/embedded';

const here = dirname(fileURLToPath(import.meta.url));
const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

// 'exit' handlers cannot await, so cleanup on exit must be synchronous.
describe('embedded Postgres cleanup', () => {
  it('killNow() stops the postmaster and removes its data without awaiting', async () => {
    const pg = await startEmbeddedPostgres();
    const pid = postmasterPid(pg.dataDir);
    expect(pid).not.toBeNull();
    expect(alive(pid!)).toBe(true);
    pg.killNow();
    expect(existsSync(pg.dataDir)).toBe(false);
    await vi.waitFor(() => expect(alive(pid!)).toBe(false), { timeout: 5_000, interval: 50 });
    await pg.stop(); // still safe afterwards
  });

  it('a process that exits without awaiting stop() leaves no Postgres behind', async () => {
    const { stdout } = await promisify(execFile)(process.execPath, ['--import', 'tsx', join(here, 'fixtures/self-start.ts')], {
      cwd: join(here, '..'),
      env: { ...process.env, TEST_DATABASE_URL: '' },
      timeout: 90_000,
    });
    const { pid, dataDir } = JSON.parse(stdout.trim().split('\n').at(-1)!) as { pid: number; dataDir: string };
    expect(pid).toBeGreaterThan(0);
    expect(existsSync(dataDir)).toBe(false);
    // SIGQUIT is an immediate shutdown; without it the orphaned postmaster
    // was reparented to pid 1 and kept running.
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000, interval: 50 });
  });
});
