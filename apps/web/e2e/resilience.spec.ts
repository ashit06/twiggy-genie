import { activePreview, expect, say, signUp, test } from './fixtures';

test('a page refresh during an order keeps the transcript and live tracking', async ({ page }) => {
  await signUp(page, {}, '/?mockDelay=0&mockStage=2');
  await say(page, 'north indian under 350');
  await activePreview(page).getByRole('button', { name: /^Confirm/ }).click();
  await expect(page.getByTestId('order-card')).toBeVisible();
  await page.reload();
  await expect(page.locator('.msg-user').first()).toContainText('north indian under 350');
  await expect(page.locator('[data-testid="preview"]')).toHaveAttribute('data-state', 'ordered');
  await expect(page.getByTestId('order-card')).toHaveAttribute('data-status', 'DELIVERED', { timeout: 15_000 });
});

test('orders and cart load errors offer a retry that works', async ({ page }) => {
  const email = await signUp(page);
  // The chat screen reads /api/orders once for the "My usual" chip; let that finish first.
  await expect.poll(() => page.evaluate(() => window.__twiggyMock!.requests.filter((r) => r.path === '/api/orders').length)).toBeGreaterThan(0);
  // Twice: React StrictMode (dev) runs the load effect twice and the first result is dropped.
  await page.evaluate(() => window.__twiggyMock!.failPaths.push('/api/orders', '/api/orders'));
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Orders' }).click();
  await expect(page.getByRole('alert')).toContainText("Orders didn't load");
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('heading', { name: 'No orders yet' })).toBeVisible();

  // The cart loads when the session starts, so fail it across a log out and log in.
  await page.evaluate(() => window.__twiggyMock!.failPaths.push('/api/cart', '/api/cart'));
  await page.getByRole('button', { name: 'Log out' }).click();
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('correct horse');
  await page.locator('form').getByRole('button', { name: 'Log in' }).click();
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Chat' }).click();
  await expect(page.locator('.cart-aside').getByRole('alert')).toContainText("Cart didn't load");
  await page.locator('.cart-aside').getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('.cart-aside')).toContainText('Nothing here yet');
});

test('a reply cut off mid-stream says so and can be retried', async ({ page }) => {
  await signUp(page);
  await page.evaluate(() => {
    const realFetch = window.fetch;
    let cut = true;
    window.fetch = async (input, init) => {
      const res = await realFetch(input, init);
      if (cut && String(input).endsWith('/api/chat')) {
        cut = false;
        const text = (await res.text()).split('\n').slice(0, 2).join('\n') + '\n';
        return new Response(text, { headers: res.headers });
      }
      return res;
    };
  });
  await page.getByLabel('Message Genie').fill('north indian under 350');
  await page.getByLabel('Message Genie').press('Enter');
  await expect(page.getByTestId('chat-error')).toContainText('cut off');
  await page.getByTestId('chat-error').getByRole('button', { name: 'Try again' }).click();
  await expect(activePreview(page)).toHaveCount(1);
});
