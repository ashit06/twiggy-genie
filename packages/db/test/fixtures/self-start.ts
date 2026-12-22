import { postmasterPid, startEmbeddedPostgres } from '../../src/testing/embedded';

// Child process for embedded.pg.test.ts. Starts embedded Postgres the way
// createPgTestDb's self-start path does, reports the postmaster, then leaves
// the way a test worker does: process.exit with no awaited cleanup.
const pg = await startEmbeddedPostgres();
console.log(JSON.stringify({ pid: postmasterPid(pg.dataDir), dataDir: pg.dataDir }));
process.exit(0);
