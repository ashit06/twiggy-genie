import { audit } from './a11y';
import { START, activePreview, expect, say, signUp, test } from './fixtures';

test('no serious accessibility problems on any screen', async ({ page }) => {
  test.setTimeout(90_000);
  await page.goto(START);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  expect(await audit(page), 'auth').toEqual([]);
  await signUp(page, { allergens: ['Peanut'], budget: '300' });
  expect(await audit(page), 'chat, empty').toEqual([]);

  await say(page, 'Lemon Rice please');
  await page.locator('.trace').last().locator('summary').click();
  expect(await audit(page), 'chat, blocked trace and preview').toEqual([]);
  await say(page, 'north indian for 12 people');
  await activePreview(page).getByRole('button', { name: /^Confirm/ }).click();
  await expect(page.getByTestId('preview-second')).toBeVisible();
  expect(await audit(page), 'chat, second confirmation').toEqual([]);
  await page.getByTestId('preview-second').getByRole('button', { name: /^Yes, place/ }).click();
  await expect(page.getByTestId('order-card')).toBeVisible();
  expect(await audit(page), 'chat, order card').toEqual([]);

  for (const [link, label] of [
    ['Orders', 'orders'],
    ['Profile', 'profile'],
    ['Connect', 'connect'],
  ] as const) {
    await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: link }).click();
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    expect(await audit(page), label).toEqual([]);
  }
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Orders' }).click();
  await page.locator('.order-row').first().click();
  await expect(page.getByTestId('order-status')).toBeVisible();
  expect(await audit(page), 'order detail').toEqual([]);
});

test('keyboard only: skip link, compose, confirm', async ({ page }) => {
  await signUp(page);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main')).toBeFocused();

  await page.getByLabel('Message Genie').focus();
  await page.keyboard.type('north indian under 350');
  await page.keyboard.press('Enter');
  const confirm = activePreview(page).getByRole('button', { name: /^Confirm/ });
  await expect(confirm).toBeVisible();
  await confirm.focus();
  const outline = await confirm.evaluate((el) => getComputedStyle(el).outlineStyle);
  expect(outline).not.toBe('none');
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('order-card')).toBeVisible();
});
