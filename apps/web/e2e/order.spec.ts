import { activePreview, expect, mockRequests, say, signUp, test } from './fixtures';

test('order: search, preview at a glance, confirm with the card id, live tracking', async ({ page }) => {
  await signUp(page, { allergens: ['Peanut'], budget: '300' });
  await say(page, 'something spicy under 300');

  const trace = page.locator('.trace').last();
  await expect(trace).toContainText('4 steps');
  await trace.locator('summary').click();
  await expect(trace).toContainText('search_restaurants');
  await expect(trace).toContainText('preview_order');

  const card = activePreview(page);
  await expect(card).toHaveCount(1);
  await expect(card.getByTestId('preview-total')).toHaveText(/^₹\d+/);
  await expect(card.getByTestId('preview-eta')).toHaveText(/~\d+ min/);
  await expect(card.getByTestId('preview-address')).toHaveText('Bengaluru city centre');
  await expect(card.getByTestId('preview-allergens')).toHaveText('Checked for you');
  await expect(card).toContainText('Free of Peanut');
  const cardId = await card.getAttribute('data-confirmation-id');
  expect(cardId).toMatch(/^cnf_[0-9a-f]{32}$/);

  // Nothing is ordered before the confirm.
  expect(await page.evaluate(() => fetch('/api/orders').then((r) => r.json()))).toEqual({ orders: [] });

  await card.getByRole('button', { name: /^Confirm/ }).click();
  const confirm = await mockRequests(page, '/api/chat/confirm');
  expect(confirm).toHaveLength(1);
  expect(confirm[0]).toMatchObject({ confirmation_id: cardId });

  const order = page.getByTestId('order-card');
  await expect(order).toBeVisible();
  await expect(page.locator('[data-testid="preview"]').first()).toHaveAttribute('data-state', 'ordered');
  await expect(page.getByTestId('cart')).toHaveCount(0);
  await expect(page.locator('.cart-aside')).toContainText('Nothing here yet');

  // Live tracking over SSE, 1-second stages in the mock.
  await expect(order).toHaveAttribute('data-status', 'ACCEPTED');
  await expect(order).toHaveAttribute('data-status', 'DELIVERED', { timeout: 10_000 });
  await expect(order.getByRole('list', { name: 'Order progress' }).getByRole('listitem')).toHaveCount(5);

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Orders' }).click();
  const row = page.locator('.order-row');
  await expect(row).toHaveCount(1);
  await expect(row).toContainText('Delivered');
  await row.click();
  await expect(page.getByTestId('order-status')).toHaveText('Delivered');
  await expect(page.getByText('What you ordered')).toBeVisible();
});

test('a typed "yes" places the pending preview', async ({ page }) => {
  await signUp(page);
  await say(page, 'north indian under 350');
  await expect(activePreview(page)).toHaveCount(1);
  await say(page, 'yes');
  await expect(page.getByTestId('order-card')).toBeVisible();
});

test('cancelling while the order is still early', async ({ page }) => {
  await signUp(page, {}, '/?mockDelay=0&mockStage=30');
  await say(page, 'north indian under 350');
  await activePreview(page).getByRole('button', { name: /^Confirm/ }).click();
  const order = page.getByTestId('order-card');
  await expect(order).toBeVisible();
  await order.getByRole('button', { name: 'Cancel this order' }).click();
  await expect(page.getByTestId('order-cancelled')).toBeVisible();
  await expect(page.getByTestId('order-card')).toHaveAttribute('data-status', 'CANCELLED');
});
