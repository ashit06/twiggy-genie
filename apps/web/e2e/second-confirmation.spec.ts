import { activePreview, expect, mockRequests, say, signUp, test } from './fixtures';

test('a total above ₹2,000 needs a second, visually distinct confirmation', async ({ page }) => {
  await signUp(page, { budget: '300' });
  await say(page, 'north indian for 12 people');
  const first = activePreview(page);
  await expect(first).toHaveAttribute('data-testid', 'preview');
  const total = Number((await first.getByTestId('preview-total').innerText()).replace(/[^\d]/g, ''));
  expect(total).toBeGreaterThan(2000);
  await expect(first).toContainText('over your ₹300 budget');
  const id = await first.getAttribute('data-confirmation-id');

  await first.getByRole('button', { name: /^Confirm/ }).click();
  const second = page.getByTestId('preview-second');
  await expect(second).toBeVisible();
  await expect(second).toContainText('Second confirmation');
  await expect(page.getByTestId('order-card')).toHaveCount(0);
  expect(await page.evaluate(() => fetch('/api/orders').then((r) => r.json()))).toEqual({ orders: [] });
  // Distinct look: dark card, not the light first card.
  const bg = await second.evaluate((el) => getComputedStyle(el).backgroundColor);
  const firstBg = await page.locator('[data-testid="preview"]').evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(bg).not.toBe(firstBg);
  await expect(page.locator('[data-testid="preview"]')).toHaveAttribute('data-state', 'superseded');

  await second.getByRole('button', { name: /^Yes, place/ }).click();
  await expect(page.getByTestId('order-card')).toBeVisible();
  const confirms = await mockRequests(page, '/api/chat/confirm');
  expect(confirms).toEqual([expect.objectContaining({ confirmation_id: id }), expect.objectContaining({ confirmation_id: id })]);
});
