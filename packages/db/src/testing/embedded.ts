import { rmSync } from 'node:fs';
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
  stop(): Promise<void>;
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
  const user = 'twiggy';
  const password = 'twiggy';
  const pg = new EmbeddedPostgres({
    databaseDir: join(dir, 'data'),
    port,
    user,
    password,
    persistent: false,
    // Keep memory low on shared 8 GB machines.
    postgresFlags: ['-c', 'shared_buffers=32MB', '-c', 'max_connections=60', '-c', 'fsync=off'],
    onLog: opts.log ? (m) => console.log('[pg]', m) : () => {},
    onError: (e) => console.error('[pg]', e),
  });
  // embedded-postgres installs its own signal handlers that may exit first;
  // remove the temp directory on exit whatever path we leave by.
  process.once('exit', () => rmSync(dir, { recursive: true, force: true }));
  await pg.initialise();
  await pg.start();
  return {
    url: `postgres://${user}:${password}@127.0.0.1:${port}/postgres`,
    port,
    stop: async () => {
      await pg.stop();
      await rm(dir, { recursive: true, force: true });
    },
  };
}
