import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect, type Page } from '@playwright/test';

// The web app against the real server (SERVICES=real, LLM_PROVIDER=mock).
// Order counts come from the real REST API, never from the page alone.

const shotDir = process.env.SCREENSHOT_DIR ?? null;
if (shotDir) mkdirSync(shotDir, { recursive: true });

async function shot(page: Page, name: string): Promise<void> {
  if (!shotDir) return;
  const width = page.viewportSize()?.width ?? 0;
  await page.screenshot({ path: join(shotDir, `${name}-${width}.png`), fullPage: true });
}

/** Fails on any page error, and on console errors other than expected 401s before sign-up. */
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
async function signUp(page: Page, opts: { diet?: string; allergens?: string[]; city?: string } = {}) {
  await page.goto('/');
  await expect(page.getByLabel('Email')).toBeVisible();
  await shot(page, '01-signup');
  await page.getByLabel('Email').fill(`real${Date.now()}${n++}@example.in`);
  await page.getByLabel('Password').fill('correct horse');
  await page.getByRole('radio', { name: new RegExp(`^${opts.diet ?? 'Vegetarian'}`) }).check();
  for (const a of opts.allergens ?? []) await page.getByRole('checkbox', { name: a, exact: true }).check();
  if (opts.city) await page.getByLabel('City').selectOption(opts.city);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByLabel('Message Genie')).toBeVisible();
}

async function say(page: Page, text: string) {
  await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible();
  await page.getByLabel('Message Genie').fill(text);
  await page.getByLabel('Message Genie').press('Enter');
  await expect(page.getByLabel('Message Genie')).toHaveValue('');
  await expect(page.locator('.msg-assistant[aria-busy="true"]')).toHaveCount(0, { timeout: 20_000 });
}

const activePreview = (page: Page) => page.locator('[data-testid^="preview"][data-state="active"]');
const serverOrders = (page: Page) =>
  page.evaluate(() => fetch('/api/orders').then((r) => r.json() as Promise<{ orders: { id: string; status: string; total: number }[] }>));

test('real server: sign up, order, edit, confirm with the card id, track to delivered', async ({ page }) => {
  await signUp(page, { allergens: ['Peanut'] });
  await shot(page, '02-chat-empty');
  expect(await page.evaluate(() => window.__twiggyMock === undefined)).toBe(true); // the real build, no mock

  await say(page, 'Something spicy, veg, no peanuts, under 300');
  const first = activePreview(page);
  await expect(first).toHaveCount(1);
  const firstId = await first.getAttribute('data-confirmation-id');
  expect(firstId).toMatch(/^cnf_[0-9a-f]{32}$/);
  await expect(first.getByTestId('preview-address')).toHaveText('Bengaluru city centre');
  const trace = page.locator('.trace').last();
  await trace.locator('summary').click();
  await expect(trace).toContainText('search_restaurants');
  await expect(trace.locator('.trace-restaurants li').first()).toBeVisible(); // tool-end restaurants from the real agent
  expect((await serverOrders(page)).orders).toEqual([]);

  await say(page, 'make it two');
  const second = activePreview(page);
  await expect(second.locator('.preview-items')).toContainText('2 ×');
  const secondId = await second.getAttribute('data-confirmation-id');
  expect(secondId).not.toBe(firstId);
  await expect(page.locator(`[data-confirmation-id="${firstId}"]`)).toHaveAttribute('data-state', 'superseded');
  await expect(page.locator(`[data-confirmation-id="${firstId}"]`).getByRole('button', { name: /^Confirm/ })).toHaveCount(0);
  await shot(page, '03-chat-preview');
  expect((await serverOrders(page)).orders).toEqual([]);

  const confirm = page.waitForRequest((r) => r.url().endsWith('/api/chat/confirm'));
  await second.getByRole('button', { name: /^Confirm/ }).click();
  expect((await confirm).postDataJSON()).toMatchObject({ confirmation_id: secondId });
  const order = page.getByTestId('order-card');
  await expect(order).toBeVisible();
  const placed = await serverOrders(page);
  expect(placed.orders).toHaveLength(1);

  // SIM_STAGE_SECONDS=2: the real ticker drives the SSE stream to DELIVERED.
  await expect(order).toHaveAttribute('data-status', 'DELIVERED', { timeout: 30_000 });
  await shot(page, '04-chat-delivered');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Orders' }).click();
  await expect(page.locator('.order-row')).toHaveCount(1);
  await shot(page, '05-orders');
  await page.locator('.order-row').click();
  await expect(page.getByTestId('order-status')).toHaveText('Delivered');
  await shot(page, '06-order-detail');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Profile' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await shot(page, '07-profile');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Connect' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await shot(page, '08-connect');
  expect((await serverOrders(page)).orders).toHaveLength(1);
});

test('real server: an order above 2000 rupees needs the second card', async ({ page }) => {
  await signUp(page, { diet: 'Non-veg', city: 'Hyderabad' });
  await say(page, '20 plates of biryani');
  const first = activePreview(page);
  const total = Number((await first.getByTestId('preview-total').innerText()).replace(/[^\d]/g, ''));
  expect(total).toBeGreaterThan(2000);
  const id = await first.getAttribute('data-confirmation-id');

  await first.getByRole('button', { name: /^Confirm/ }).click();
  const second = page.getByTestId('preview-second');
  await expect(second).toBeVisible();
  await expect(second).toContainText('Second confirmation');
  await shot(page, '09-second-confirmation');
  expect((await serverOrders(page)).orders).toEqual([]);
  await expect(page.getByTestId('order-card')).toHaveCount(0);

  const confirm = page.waitForRequest((r) => r.url().endsWith('/api/chat/confirm'));
  await second.getByRole('button', { name: /^Yes, place/ }).click();
  expect((await confirm).postDataJSON()).toMatchObject({ confirmation_id: id });
  await expect(page.getByTestId('order-card')).toBeVisible();
  const orders = (await serverOrders(page)).orders;
  expect(orders).toHaveLength(1);
  expect(orders[0]!.total).toBe(total);
});

test('@mobile real server at 375px: sign up, order, confirm, orders', async ({ page }) => {
  await signUp(page, { allergens: ['Peanut'] });
  await shot(page, '02-chat-empty');
  await say(page, 'Something spicy, veg, no peanuts, under 300');
  await expect(activePreview(page)).toHaveCount(1);
  await shot(page, '03-chat-preview');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  await activePreview(page).getByRole('button', { name: /^Confirm/ }).click();
  await expect(page.getByTestId('order-card')).toBeVisible();
  expect((await serverOrders(page)).orders).toHaveLength(1);
  await shot(page, '04-chat-ordered');
  const nav = page.getByRole('navigation', { name: 'Main, mobile' });
  await nav.getByRole('link', { name: 'Orders' }).click();
  await expect(page.locator('.order-row')).toHaveCount(1);
  await shot(page, '05-orders');
  await nav.getByRole('link', { name: 'Profile' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await shot(page, '07-profile');
  await nav.getByRole('link', { name: 'Connect' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await shot(page, '08-connect');
});
