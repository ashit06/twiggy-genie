import { activePreview, expect, mockRequests, say, signUp, test } from './fixtures';

test('"make it two" with an empty cart asks one question and changes nothing', async ({ page }) => {
  await signUp(page);
  await say(page, 'make it two');
  await expect(page.locator('.msg-assistant').last()).toContainText('What would you like me to get?');
  await expect(page.locator('[data-testid^="preview"]')).toHaveCount(0);
  await expect(page.locator('.cart-aside')).toContainText('Nothing here yet');
  expect(await mockRequests(page, '/api/chat')).toHaveLength(1);
});

test('edits: make it two, swap for less spicy; old cards cannot be confirmed', async ({ page }) => {
  await signUp(page);
  await say(page, 'something spicy under 300');
  const first = page.locator('[data-testid="preview"]').nth(0);
  const firstId = await first.getAttribute('data-confirmation-id');

  await say(page, 'make it two');
  await expect(page.locator('.cart-aside .stepper-value')).toHaveText('2');
  await expect(first).toHaveAttribute('data-state', 'superseded');
  await expect(first.getByRole('button', { name: /^Confirm/ })).toHaveCount(0);
  await expect(first).toContainText('Replaced by a newer preview');
  const second = activePreview(page);
  await expect(second).toHaveCount(1);
  await expect(second.locator('.preview-items')).toContainText('2 ×');
  const secondId = await second.getAttribute('data-confirmation-id');
  expect(secondId).not.toBe(firstId);

  const spiceBefore = await page.locator('.cart-aside .spice i.on').count();
  await say(page, 'swap it for something less spicy');
  await expect(page.locator('.trace').last()).toContainText('4 steps');
  const spiceAfter = await page.locator('.cart-aside .spice i.on').count();
  expect(spiceAfter).toBeLessThan(spiceBefore);
  await expect(page.locator('.cart-aside .stepper-value')).toHaveText('2');
  const third = activePreview(page);
  const thirdId = await third.getAttribute('data-confirmation-id');
  expect(thirdId).not.toBe(secondId);

  await third.getByRole('button', { name: /^Confirm/ }).click();
  await expect(page.getByTestId('order-card')).toHaveCount(1);
  const confirms = await mockRequests(page, '/api/chat/confirm');
  expect(confirms).toEqual([expect.objectContaining({ confirmation_id: thirdId })]);
});

test('changing the cart from the panel makes the open preview stale', async ({ page }) => {
  await signUp(page);
  await say(page, 'north indian under 350');
  const card = activePreview(page);
  await expect(card).toHaveCount(1);
  await page.locator('.cart-aside').getByRole('button', { name: /^One more/ }).click();
  await expect(page.locator('.cart-aside .stepper-value')).toHaveText('2');
  const stale = page.locator('[data-testid="preview"]').last();
  await expect(stale).toHaveAttribute('data-state', 'stale');
  await expect(stale).toContainText('Your cart changed');
  await expect(stale.getByRole('button', { name: /^Confirm/ })).toHaveCount(0);

  await page.locator('.cart-aside').getByRole('button', { name: 'Review order with Genie' }).click();
  await expect(activePreview(page)).toHaveCount(1);
  await expect(activePreview(page).locator('.preview-items')).toContainText('2 ×');
});
