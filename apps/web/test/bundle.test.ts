import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { describe, expect, it } from 'vitest';

// The dev/test mock must never ship. A production build compiles
// __TWIGGY_MOCK__ to false, so the mock module and the dataset it embeds
// must be absent from every emitted file.
const root = fileURLToPath(new URL('..', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((d) => (d.isDirectory() ? files(join(dir, d.name)) : [join(dir, d.name)]));
}

describe('production bundle', () => {
  it('contains the app and none of the mock', async () => {
    const outDir = mkdtempSync(join(tmpdir(), 'twiggy-web-build-'));
    try {
      await build({ root, configFile: join(root, 'vite.config.ts'), mode: 'production', logLevel: 'silent', build: { outDir, emptyOutDir: true } });
      const text = files(outDir)
        .filter((f) => /\.(js|css|html)$/.test(f))
        .map((f) => readFileSync(f, 'utf8'))
        .join('\n');
      expect(text).toContain('Twiggy');
      for (const marker of ['MOCK CONTRACT VIOLATION', 'twiggy-mock-db', 'Mysore Masala Dosa', 'installMock', 'mock-genie', '__twiggyMock']) {
        expect(text, marker).not.toContain(marker);
      }
    } finally {
      rmSync(outDir, { recursive: true, force: true });
    }
  }, 120_000);
});
