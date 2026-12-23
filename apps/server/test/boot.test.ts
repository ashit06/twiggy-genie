import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { findDish, mcpClient, mcpTokenHttp, signupHttp, type RealServer } from './real-harness';

// Boots the real entry point (src/main.ts --local) as its own process, the way
// `npm run dev` does: no DATABASE_URL, PGlite migrated and seeded at boot,
// SERVICES unset (so the default, real). Checks the startup log CI greps for,
// that the order ticker runs (its SSE events arrive), and a clean SIGTERM.

const repo = fileURLToPath(new URL('../../../', import.meta.url));

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as { port: number }).port;
      srv.close(() => resolve(port));
    });
  });
}

function waitFor(child: ChildProcess, log: { text: string }, pattern: RegExp, ms: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timed out waiting for ${pattern}; log: ${log.text.slice(-500)}`)), ms);
    const check = () => {
      if (pattern.test(log.text)) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout?.on('data', check);
    child.stderr?.on('data', check);
    child.once('exit', (code) => {
      clearTimeout(timer);
      if (pattern.test(log.text)) resolve();
      else reject(new Error(`exited with ${code} before ${pattern}; log: ${log.text.slice(-500)}`));
    });
    check();
  });
}

describe('main.ts boot', () => {
  it('npm run dev style boot: PGlite migrated and seeded, real services, ticker running, clean SIGTERM', async () => {
    const port = await freePort();
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, PORT: String(port), HOST: '127.0.0.1', SIM_STAGE_SECONDS: '1' };
    const child = spawn(process.execPath, ['--import', 'tsx', 'apps/server/src/main.ts', '--local'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
    const log = { text: '' };
    child.stdout!.on('data', (d: Buffer) => (log.text += d.toString()));
    child.stderr!.on('data', (d: Buffer) => (log.text += d.toString()));
    try {
      await waitFor(child, log, /listening on/, 90_000);
      expect(log.text).toContain('local PGlite, real services');
      const base = `http://127.0.0.1:${port}`;
      const ready = await fetch(`${base}/readyz`);
      expect(ready.status).toBe(200);
      expect(await ready.json()).toEqual({ ok: true, restaurants: 120, reason: null });

      const s = { base } as RealServer;
      const user = await signupHttp(s, { diet: 'veg', city: 'Pune' });
      const m = await mcpClient(s, await mcpTokenHttp(s, user));
      const { dish } = await findDish(m, { query: 'noodles' });
      await m.ok('add_to_cart', { dish_id: dish.id });
      const preview = await m.ok('preview_order');
      const placed = await m.ok('place_order', { confirmation_id: preview.confirmation_id });
      await m.close();

      // Status changes reach SSE only through the ticker's bus events.
      const controller = new AbortController();
      const res = await fetch(`${base}/api/orders/${placed.order.id}/events`, { headers: { cookie: user.cookie }, signal: controller.signal });
      const reader = res.body!.getReader();
      let text = '';
      const deadline = Date.now() + 15_000;
      while (!text.includes('"status":"DELIVERED"') && Date.now() < deadline) {
        const chunk = await reader.read();
        if (chunk.done) break;
        text += new TextDecoder().decode(chunk.value);
      }
      controller.abort();
      for (const status of ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED']) expect(text).toContain(`"status":"${status}"`);
    } finally {
      const exited = new Promise<number | null>((resolve) => child.once('exit', (code) => resolve(code)));
      if (child.exitCode === null) child.kill('SIGTERM');
      const code = await Promise.race([exited, new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), 10_000))]);
      if (code === 'timeout') child.kill('SIGKILL');
      expect(code).toBe(0);
      expect(log.text).toContain('SIGTERM received, shutting down');
    }
  }, 120_000);
});
