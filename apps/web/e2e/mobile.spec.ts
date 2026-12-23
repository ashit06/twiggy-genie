import type { Page } from '@playwright/test';
import { activePreview, expect, say, signUp, test } from './fixtures';

const noSideScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1);

test('@mobile sign up, order and use the cart sheet at 375px', async ({ page }) => {
  await signUp(page, { allergens: ['Peanut'] });
  expect(await noSideScroll(page)).toBe(true);
  await expect(page.getByRole('navigation', { name: 'Main, mobile' })).toBeVisible();
  await expect(page.getByTestId('cart-bar')).toHaveCount(0);

  await say(page, 'something spicy under 300');
  const card = activePreview(page);
  await expect(card.getByTestId('preview-total')).toBeInViewport();
  await expect(card.getByTestId('preview-address')).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);

  const bar = page.getByTestId('cart-bar');
  await expect(bar).toContainText('1 item');
  await bar.click();
  const sheet = page.getByRole('dialog', { name: 'Your cart' });
  await expect(sheet).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Close cart' })).toBeFocused();
  await sheet.getByRole('button', { name: /^One more/ }).click();
  await expect(sheet.locator('.stepper-value')).toHaveText('2');
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(bar).toContainText('2 items');

  await bar.click();
  await page.getByRole('dialog', { name: 'Your cart' }).getByRole('button', { name: 'Review order with Genie' }).click();
  await expect(activePreview(page)).toContainText('2 ×');
  await activePreview(page).getByRole('button', { name: /^Confirm/ }).click();
  await expect(page.getByTestId('order-card')).toBeVisible();

  await page.getByRole('navigation', { name: 'Main, mobile' }).getByRole('link', { name: 'Orders' }).click();
  await expect(page.locator('.order-row')).toHaveCount(1);
  expect(await noSideScroll(page)).toBe(true);
  await page.getByRole('navigation', { name: 'Main, mobile' }).getByRole('link', { name: 'Connect' }).click();
  expect(await noSideScroll(page)).toBe(true);
});
