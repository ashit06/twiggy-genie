import type { Page } from '@playwright/test';
import { expect, signUp, test } from './fixtures';

// LLD 8.7: while Genie's AI model is rate limited, the server sends a
// `waiting_for_ai` trace step. The chat shows it as a friendly status in
// plain words, never as a raw tool name, on desktop and at 375 px.

/** The next /api/chat reply is a stream that waits 25 s (shown) for the AI, then answers. */
async function slowAiOnce(page: Page): Promise<void> {
  await page.evaluate(() => {
    const realFetch = window.fetch;
    let once = true;
    window.fetch = async (input, init) => {
      if (!once || !String(input).endsWith('/api/chat')) return realFetch(input, init);
      once = false;
      const real = await realFetch(input, init);
      const lines = (await real.text()).split('\n').filter(Boolean);
      const start = lines[0]!;
      const enc = new TextEncoder();
      const ev = (e: unknown) => enc.encode(JSON.stringify(e) + '\n');
      const stream = new ReadableStream<Uint8Array>({
        async start(c) {
          c.enqueue(enc.encode(start + '\n'));
          c.enqueue(ev({ type: 'tool-start', call_id: 'call_wait', name: 'waiting_for_ai', args: { model: 'google:lite', reason: 'rate_limit', seconds: 25 } }));
          // Held until the test releases it, so the status can be checked while it waits.
          await new Promise<void>((resolve) => ((window as unknown as { __releaseWait: () => void }).__releaseWait = resolve));
          c.enqueue(ev({ type: 'tool-end', call_id: 'call_wait', name: 'waiting_for_ai', ok: true, ms: 25000, summary: "Genie's AI was at its rate limit; waited 25 s", error_code: null }));
          for (const l of lines.slice(1)) c.enqueue(enc.encode(l + '\n'));
          c.close();
        },
      });
      return new Response(stream, { headers: real.headers });
    };
  });
}

async function checkWait(page: Page) {
  await slowAiOnce(page);
  await page.getByLabel('Message Genie').fill('north indian under 350');
  await page.getByLabel('Message Genie').press('Enter');
  const status = page.getByTestId('wait-status');
  await expect(status).toHaveText("Genie's AI is busy, waiting about 25 s");
  await expect(status).toHaveAttribute('role', 'status');
  await expect(status).toBeInViewport();
  await expect(page.locator('.trace')).not.toContainText('waiting_for_ai');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await page.evaluate(() => (window as unknown as { __releaseWait: () => void }).__releaseWait());
  await expect(status).toHaveCount(0);
  await expect(page.locator('.msg-assistant[aria-busy="true"]')).toHaveCount(0);
  await expect(page.locator('.trace').last()).toContainText("Waited for Genie's AI");
}

test('a rate-limited AI shows a friendly waiting status, then the reply', async ({ page }) => {
  await signUp(page);
  await checkWait(page);
});

test('@mobile the waiting status fits a 375 px screen', async ({ page }) => {
  await signUp(page);
  await checkWait(page);
});
