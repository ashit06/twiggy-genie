import { readFileSync, rmSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** A random free TCP port on localhost. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      srv.close(() => (typeof addr === 'object' && addr ? resolve(addr.port) : reject(new Error('no port'))));
    });
  });
}

export interface EmbeddedPg {
  url: string;
  port: number;
  dataDir: string;
  stop(): Promise<void>;
  /**
   * Synchronous last resort: SIGQUIT (immediate shutdown) to the postmaster and
   * remove the data directory. Safe to call from a process 'exit' handler,
   * where async work such as stop() never finishes. Idempotent.
   */
  killNow(): void;
}

/** Postmaster pid from DATA/postmaster.pid (first line), or null when not running. */
export function postmasterPid(dataDir: string): number | null {
  try {
    const pid = Number(readFileSync(join(dataDir, 'postmaster.pid'), 'utf8').split('\n')[0]);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Start a throwaway Postgres 16 (embedded-postgres binaries, no Docker) in a
 * fresh temp directory on a random free port. stop() shuts it down and removes
 * the directory.
 */
export async function startEmbeddedPostgres(opts: { log?: boolean } = {}): Promise<EmbeddedPg> {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const dir = await mkdtemp(join(tmpdir(), 'twiggy-pg-'));
  const port = await freePort();
  const dataDir = join(dir, 'data');
  const user = 'twiggy';
  const password = 'twiggy';
  const pg = new EmbeddedPostgres({
    databaseDir: dataDir,
    port,
    user,
    password,
    persistent: false,
    // Keep memory low on shared 8 GB machines.
    postgresFlags: ['-c', 'shared_buffers=32MB', '-c', 'max_connections=60', '-c', 'fsync=off'],
    onLog: opts.log ? (m) => console.log('[pg]', m) : () => {},
    onError: (e) => console.error('[pg]', e),
  });
  let pid: number | null = null;
  let stopped = false;
  const killNow = () => {
    stopped = true;
    if (pid !== null) {
      try {
        process.kill(pid, 'SIGQUIT');
      } catch {
        // Already gone.
      }
      pid = null;
    }
    rmSync(dir, { recursive: true, force: true });
  };
  // embedded-postgres only stops its servers on signals (async exit hook), and
  // a spawned child outlives a parent that calls process.exit. 'exit' handlers
  // must be synchronous, so kill the postmaster by pid and remove the data.
  process.once('exit', killNow);
  await pg.initialise();
  await pg.start();
  pid = postmasterPid(dataDir);
  return {
    url: `postgres://${user}:${password}@127.0.0.1:${port}/postgres`,
    port,
    dataDir,
    stop: async () => {
      // After killNow() the child has already gone, and embedded-postgres's
      // stop() would wait forever for an 'exit' event that already fired.
      if (stopped) return;
      stopped = true;
      await pg.stop();
      pid = null;
      process.removeListener('exit', killNow);
      await rm(dir, { recursive: true, force: true });
    },
    killNow,
  };
}
