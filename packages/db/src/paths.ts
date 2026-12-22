import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/**
 * Repo root: TWIGGY_ROOT if set, else the nearest ancestor (of this file, then
 * of the working directory) that holds data/restaurants.json. Works from
 * source, from vitest and from the bundled server in apps/server/dist.
 */
export function repoRoot(): string {
  if (process.env.TWIGGY_ROOT) return resolve(process.env.TWIGGY_ROOT);
  for (const start of [import.meta.dirname, process.cwd()]) {
    let dir = start;
    for (;;) {
      if (existsSync(join(dir, 'data', 'restaurants.json')) && existsSync(join(dir, 'packages', 'db'))) return dir;
      const parent = dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  throw new Error('Cannot find the repo root (data/restaurants.json). Set TWIGGY_ROOT.');
}

export const dataDir = () => join(repoRoot(), 'data');
export const migrationsDir = () => join(repoRoot(), 'packages', 'db', 'drizzle');
