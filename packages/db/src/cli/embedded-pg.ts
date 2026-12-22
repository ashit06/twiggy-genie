import { startEmbeddedPostgres } from '../testing/embedded';

// Dev helper: start a throwaway Postgres 16 on a random free port and print
// its DATABASE_URL. Ctrl-C (or SIGTERM to this pid) stops it and deletes the
// data. Usage: npm run db:embedded -w @twiggy/db
const pg = await startEmbeddedPostgres();
console.log(`DATABASE_URL=${pg.url}`);
console.log(`pid ${process.pid}; send SIGTERM or press Ctrl-C to stop.`);
const stop = async () => {
  await pg.stop();
  process.exit(0);
};
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
setInterval(() => {}, 1 << 30);
