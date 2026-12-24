import { afterEach, expect, it, vi } from 'vitest';
import { loadConfig } from './config';
import { createKeepAwake } from './keep-awake';

afterEach(() => void vi.useRealTimers());

it('requests the public /healthz on every interval, survives failures, and stops', async () => {
  vi.useFakeTimers();
  const log = vi.fn();
  const send = vi.fn(async (_url: string) => new Response('ok'));
  send.mockRejectedValueOnce(new TypeError('down'));
  const task = createKeepAwake('https://genie.example', { intervalMs: 1000, fetch: send, log });
  task.start();
  task.start();
  await vi.advanceTimersByTimeAsync(3000);
  expect(send.mock.calls.map((c) => c[0])).toEqual(Array(3).fill('https://genie.example/healthz'));
  // One failure, then the first success; later successes stay quiet.
  expect(log.mock.calls.map((c) => c[0])).toEqual(['[keep-awake] ping failed: TypeError', '[keep-awake] first ping reached the public URL']);
  await task.stop();
  await vi.advanceTimersByTimeAsync(5000);
  expect(send).toHaveBeenCalledTimes(3);
});

it('is off unless KEEP_AWAKE is true', () => {
  expect(loadConfig({}, ['--local']).keepAwake).toBe(false);
  expect(loadConfig({ KEEP_AWAKE: 'true' }, ['--local']).keepAwake).toBe(true);
});
