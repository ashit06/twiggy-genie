import type { BackgroundTask } from '@twiggy/contracts';

// A free Render instance sleeps after 15 minutes without inbound traffic. With
// KEEP_AWAKE=true the server requests its own public /healthz every ten
// minutes. /healthz does not touch the database, so Neon can still suspend.
// .github/workflows/keep-awake.yml is the backup that wakes a stopped server.

export const KEEP_AWAKE_INTERVAL_MS = 10 * 60_000;

export interface KeepAwakeOptions {
  intervalMs?: number;
  fetch?: (url: string, init: { signal: AbortSignal }) => Promise<Response>;
  log?: (message: string) => void;
}

export function createKeepAwake(baseUrl: string, opts: KeepAwakeOptions = {}): BackgroundTask {
  const url = new URL('/healthz', baseUrl).href;
  const send = opts.fetch ?? fetch;
  const log = opts.log ?? ((m: string) => console.error(m));
  let timer: ReturnType<typeof setInterval> | null = null;
  let confirmed = false;
  const ping = async () => {
    try {
      const res = await send(url, { signal: AbortSignal.timeout(30_000) });
      await res.body?.cancel();
      if (!res.ok) log(`[keep-awake] ping answered ${res.status}`);
      else if (!confirmed) {
        confirmed = true;
        log('[keep-awake] first ping reached the public URL');
      }
    } catch (error) {
      log(`[keep-awake] ping failed: ${error instanceof Error ? error.name : typeof error}`);
    }
  };
  return {
    name: 'keep-awake',
    start() {
      if (timer) return;
      timer = setInterval(() => void ping(), opts.intervalMs ?? KEEP_AWAKE_INTERVAL_MS);
      timer.unref?.();
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
