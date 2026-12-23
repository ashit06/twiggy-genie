import { test as base, expect, type Browser, type Page } from '@playwright/test';
import { audit } from '../e2e/a11y';

// B4 group order against the REAL server (SERVICES=real, LLM_PROVIDER=mock):
// two browser contexts, a host and a guest with a peanut allergy. Order counts
// come from the real REST API.

const test = base.extend<{ consoleErrors: string[] }>({
  consoleErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error' && !/status of 401/.test(m.text())) errors.push(m.text());
      });
      page.on('pageerror', (e) => errors.push(String(e)));
      await use(errors);
      expect(errors, 'console errors').toEqual([]);
    },
    { auto: true },
  ],
});

let n = 0;
async function signUp(page: Page, opts: { diet: string; allergens?: string[]; email: string }) {
  await expect(page.getByLabel('Email')).toBeVisible();
  await page.getByLabel('Email').fill(opts.email);
  await page.getByLabel('Password').fill('correct horse');
  await page.getByRole('radio', { name: new RegExp(`^${opts.diet}`) }).check();
  for (const a of opts.allergens ?? []) await page.getByRole('checkbox', { name: a, exact: true }).check();
  await page.getByRole('button', { name: 'Create account' }).click();
}

async function guestPage(browser: Browser) {
  const context = await browser.newContext({ viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true, locale: 'en-IN' });
  const page = await context.newPage();
  const errors: string[] = [];
  page.on('console', (m) => {
    if (m.type() === 'error' && !/status of 40[14]/.test(m.text())) errors.push(m.text());
  });
  page.on('pageerror', (e) => errors.push(String(e)));
  return { context, page, errors };
}

const serverOrders = (page: Page) =>
  page.evaluate(() => fetch('/api/orders').then((r) => r.json() as Promise<{ orders: { id: string; total: number; items: { dish_id: string; quantity: number }[] }[] }>));

test('real server: a host and an allergic guest order together', async ({ page, browser }) => {
  test.setTimeout(150_000);
  const stamp = `${Date.now()}${n++}`;

  // Host: non-veg, no allergies. Genie would normally fill the cart; set it through the cart API.
  await page.goto('/');
  await signUp(page, { diet: 'Non-veg', email: `meera.host${stamp}@example.in` });
  await expect(page.getByLabel('Message Genie')).toBeVisible();
  for (const [dish_id, quantity] of [['D0001', 1], ['D0010', 1]] as const) {
    const status = await page.evaluate(
      ([d, q]) => fetch('/api/cart/items', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dish_id: d, quantity: q }) }).then((r) => r.status),
      [dish_id, quantity] as const,
    );
    expect(status).toBe(200);
  }
  await page.reload();
  const cart = page.locator('.cart-aside');
  await expect(cart.locator('.cart-line')).toHaveCount(2);

  await cart.getByRole('button', { name: 'Order with friends' }).click();
  const linkInput = cart.getByTestId('group-link');
  await expect(linkInput).toBeVisible();
  const link = await linkInput.inputValue();
  expect(link).toMatch(/\/group\/[A-Za-z0-9_-]{43}$/);
  await expect(cart.getByTestId('added-by').first()).toContainText('You ×1');
  expect(await audit(page), 'host cart with a group').toEqual([]);

  // Guest at 375 px: allergic to peanut. Opens the link, signs up, joins.
  const guest = await guestPage(browser);
  try {
    await guest.page.goto(link);
    await signUp(guest.page, { diet: 'Vegetarian', allergens: ['Peanut'], email: `asha.guest${stamp}@example.in` });
    await expect(guest.page.getByRole('heading', { name: /^Join Meera's group order/ })).toBeVisible();
    expect(await audit(guest.page), 'join page at 375px').toEqual([]);
    await guest.page.getByLabel('Name to show the group (optional)').fill('Asha');
    await guest.page.getByRole('button', { name: 'Join group' }).click();
    await expect(guest.page).toHaveURL(/\/group$/);

    const shared = guest.page.getByTestId('group-cart');
    const lemon = shared.getByTestId('group-line').filter({ hasText: 'Lemon Rice' });
    await expect(lemon.getByTestId('group-blocked')).toContainText('Contains peanut');
    await expect(lemon.getByTestId('added-by')).toContainText('Meera ×1');
    await expect(guest.page.getByTestId('group-blocked-notice')).toBeVisible();
    // Privacy: the guest page never shows the host's email.
    await expect(guest.page.locator('body')).not.toContainText('@example.in');
    // The menu is checked for the whole group: peanut dishes cannot be added.
    const menu = guest.page.getByTestId('group-menu');
    await expect(menu.getByRole('button', { name: 'Add Lemon Rice (Regular)' })).toBeDisabled();
    await menu.getByRole('button', { name: 'Add Mysore Masala Dosa' }).first().click();
    const dosa = shared.getByTestId('group-line').filter({ hasText: 'Mysore Masala Dosa' });
    await expect(dosa).toContainText('2 × Mysore Masala Dosa');
    await expect(dosa.getByTestId('added-by')).toContainText('You ×1');
    expect(await audit(guest.page), 'group page at 375px').toEqual([]);
    const width = await guest.page.evaluate(() => document.documentElement.scrollWidth);
    expect(width).toBeLessThanOrEqual(375);

    // Host: polling shows the new member and who added what; the peanut line is flagged.
    await expect(cart.getByRole('list', { name: 'Members' })).toContainText('Asha', { timeout: 10_000 });
    await expect(cart.locator('.cart-line').filter({ hasText: 'Mysore Masala Dosa' }).getByTestId('added-by')).toContainText('Asha ×1', { timeout: 10_000 });
    await expect(cart.locator('.cart-line').filter({ hasText: 'Lemon Rice' }).getByTestId('group-blocked')).toContainText('Contains peanut');

    // The host edits the cart through Genie (update_cart, then preview_order on the host's normal tools):
    // the preview is refused, naming the dish and the allergen, never the person.
    await page.getByLabel('Message Genie').fill('make the dosa 3');
    await page.getByLabel('Message Genie').press('Enter');
    await expect(page.getByLabel('Message Genie')).toHaveValue('');
    await expect(page.locator('.msg-assistant[aria-busy="true"]')).toHaveCount(0, { timeout: 20_000 });
    const reply = page.locator('.msg-assistant').last();
    await expect(reply).toContainText('a group member is allergic to peanut');
    await expect(reply).not.toContainText('Asha');
    expect((await serverOrders(page)).orders).toEqual([]);

    // Host removes the unsafe line from the group page, then reviews and places.
    await page.goto('/group');
    await expect(page.getByRole('heading', { level: 1, name: 'Group order' })).toBeVisible();
    await expect(page.getByTestId('group-menu').getByRole('listitem').first()).toBeVisible();
    expect(await audit(page), 'host group page').toEqual([]);
    await page.getByRole('button', { name: 'Remove Lemon Rice (Regular) from the order' }).click();
    await expect(page.getByTestId('group-line').filter({ hasText: 'Lemon Rice' })).toHaveCount(0);
    await expect(page.getByTestId('group-blocked-notice')).toHaveCount(0);
    await page.getByRole('link', { name: 'Review and place in chat' }).click();
    // Any Genie edit ends in preview_order; whichever dish it picks, the preview is the cart as it stands.
    await page.getByLabel('Message Genie').fill('make the dosa 4');
    await page.getByLabel('Message Genie').press('Enter');
    const preview = page.locator('[data-testid^="preview"][data-state="active"]');
    await expect(preview).toHaveCount(1, { timeout: 20_000 });
    const previewTotal = Number((await preview.getByTestId('preview-total').innerText()).replace(/[^\d]/g, ''));
    await expect(preview).not.toContainText('Lemon Rice');
    await preview.getByRole('button', { name: /^Confirm/ }).click();
    await expect(page.getByTestId('order-card')).toBeVisible();
    const placed = (await serverOrders(page)).orders;
    expect(placed).toHaveLength(1);
    expect(placed[0]!.total).toBe(previewTotal);
    expect(placed[0]!.items.map((i) => i.dish_id)).not.toContain('D0010');
    // The guest's dosa went in with the host's.
    expect(placed[0]!.items.find((i) => i.dish_id === 'D0001')?.quantity).toBeGreaterThanOrEqual(2);

    // The guest sees that the order went in; the guest has no order of their own.
    await expect(guest.page.getByTestId('group-ended')).toContainText('The host placed the order', { timeout: 10_000 });
    expect((await serverOrders(guest.page)).orders).toEqual([]);
    expect(guest.errors, 'guest console errors').toEqual([]);
  } finally {
    await guest.context.close();
  }
});
