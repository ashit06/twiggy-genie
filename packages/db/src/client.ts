import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { migrate as migratePglite } from 'drizzle-orm/pglite/migrator';
import { drizzle as drizzlePg } from 'drizzle-orm/node-postgres';
import { migrate as migratePg } from 'drizzle-orm/node-postgres/migrator';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';
import * as schema from './schema';
import { migrationsDir } from './paths';

export type Schema = typeof schema;
/** Driver-neutral database type. Both PGlite and node-postgres satisfy it. */
export type Database = PgDatabase<PgQueryResultHKT, Schema>;
/** What `db.transaction(async (tx) => ...)` hands you. */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type DbExecutor = Database | Transaction;

export interface DbHandle {
  db: Database;
  kind: 'pglite' | 'pg';
  /** Apply migrations from packages/db/drizzle. Safe to run again. */
  migrate(): Promise<void>;
  close(): Promise<void>;
}

export type DbConfig =
  | {
      kind: 'pg';
      url: string;
      max?: number;
      /**
       * Called when an idle pooled connection fails (server restart, idle reap,
       * pg_terminate_backend). The pool drops that client and reconnects on the
       * next query. Default: log one line. Without a listener, node-postgres
       * re-emits the error as an uncaught exception and kills the process.
       */
      onPoolError?: (error: Error) => void;
    }
  /** dataDir: a directory for a persistent database, omitted for in-memory. */
  | { kind: 'pglite'; dataDir?: string };

/**
 * The one database factory. node-postgres for DATABASE_URL (Neon, CI,
 * embedded-postgres); PGlite for fast tests and the no-database local mode.
 * PGlite is a single connection, so it cannot prove row locking.
 */
export async function createDb(config: DbConfig): Promise<DbHandle> {
  if (config.kind === 'pg') {
    const pool = new pg.Pool({ connectionString: config.url, max: config.max ?? 10 });
    const onPoolError = config.onPoolError ?? logPoolError;
    pool.on('error', (error) => onPoolError(error));
    const db = drizzlePg({ client: pool, schema }) as unknown as Database;
    return {
      db,
      kind: 'pg',
      migrate: () => migratePg(drizzlePg({ client: pool, schema }), { migrationsFolder: migrationsDir() }),
      close: () => pool.end(),
    };
  }
  const client = config.dataDir ? new PGlite(config.dataDir) : new PGlite();
  await client.waitReady;
  const native = drizzlePglite({ client, schema });
  return {
    db: native as unknown as Database,
    kind: 'pglite',
    migrate: () => migratePglite(native, { migrationsFolder: migrationsDir() }),
    close: () => client.close(),
  };
}

function logPoolError(error: Error): void {
  const code = (error as { code?: unknown }).code;
  console.error(`[db] idle Postgres connection failed${typeof code === 'string' ? ` (${code})` : ''}: ${error.message}`);
}

/** DATABASE_URL -> pg, otherwise an error. Local PGlite mode must be asked for explicitly. */
export function dbConfigFromEnv(env: NodeJS.ProcessEnv = process.env): DbConfig {
  if (env.DATABASE_URL) return { kind: 'pg', url: env.DATABASE_URL };
  throw new Error('DATABASE_URL is not set. For a local run without Postgres use `npm run start:local`.');
}
