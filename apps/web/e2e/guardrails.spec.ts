import { activePreview, expect, say, signUp, test } from './fixtures';

test('a blocked dish shows plainly in the tool trace, then a safe alternative', async ({ page }) => {
  await signUp(page, { allergens: ['Peanut'] });
  await say(page, 'Lemon Rice please');
  const trace = page.locator('.trace').last();
  await expect(trace.locator('summary')).toContainText('1 blocked');
  await trace.locator('summary').click();
  await expect(trace.locator('.trace-error')).toContainText('Blocked: contains peanut');
  await expect(activePreview(page)).toHaveCount(1);
  await expect(activePreview(page)).toContainText('Free of Peanut');
});

test('model text claiming an order does not create an order card', async ({ page }) => {
  await signUp(page);
  await page.evaluate(() => (window.__twiggyMock!.hooks.nextReply = 'Your order is placed! It will arrive in 20 minutes.'));
  await say(page, 'order my usual');
  await expect(page.locator('.msg-assistant').last()).toContainText('Your order is placed!');
  await expect(page.getByTestId('order-card')).toHaveCount(0);
  await expect(page.locator('[data-testid^="preview"]')).toHaveCount(0);
});

test('model text is rendered as sanitised markdown, never raw HTML', async ({ page }) => {
  await signUp(page);
  await page.evaluate(
    () =>
      (window.__twiggyMock!.hooks.nextReply =
        '**Bold pick** <img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script> [link](javascript:alert(1)) <b>raw</b>'),
  );
  await say(page, 'hello');
  const msg = page.locator('.msg-assistant').last();
  await expect(msg.locator('strong')).toHaveText('Bold pick');
  await expect(msg.locator('img, script, b')).toHaveCount(0);
  expect(await page.evaluate(() => (window as unknown as { __pwned?: number }).__pwned)).toBeUndefined();
  const href = await msg.locator('a').getAttribute('href').catch(() => null);
  expect(href ?? '').not.toContain('javascript:');
});

test('LLM unavailable shows a calm error with a working retry', async ({ page }) => {
  await signUp(page);
  await page.evaluate(() => (window.__twiggyMock!.hooks.failNext = 'LLM_UNAVAILABLE'));
  await say(page, 'north indian under 350');
  const err = page.getByTestId('chat-error');
  await expect(err).toContainText('Genie is taking a short break');
  await expect(err).toContainText('nothing was ordered');
  await err.getByRole('button', { name: 'Try again' }).click();
  await expect(activePreview(page)).toHaveCount(1);
});

test('a restaurant that closes after the add blocks the cart', async ({ page }) => {
  await signUp(page);
  await say(page, 'north indian under 350');
  const id = await page.evaluate(() => window.__twiggyMock!.backend.cart(window.__twiggyMock!.backend.db.session!).restaurant!.id);
  await page.evaluate((rid) => window.__twiggyMock!.backend.closeRestaurant(rid), id);
  await page.reload();
  await expect(page.getByTestId('cart-closed')).toContainText('is closed');
  await expect(page.locator('.cart-aside').getByRole('button', { name: 'Review order with Genie' })).toBeDisabled();
  // The old preview from before the reload is still on screen; confirming it is refused.
  const card = activePreview(page);
  await card.getByRole('button', { name: /^Confirm/ }).click();
  await expect(page.locator('.msg-assistant').last()).toContainText('closed');
  await expect(page.getByTestId('order-card')).toHaveCount(0);
});
