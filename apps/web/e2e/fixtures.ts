import { test as base, expect, type Page } from '@playwright/test';

/** Mock knobs: no streaming delay, 1-second order stages. */
export const START = '/?mockDelay=0&mockStage=1';

/**
 * Every test fails on a console error or page error. The mock logs
 * "MOCK CONTRACT VIOLATION" as an error whenever it would send something
 * that does not match @twiggy/contracts, so this also enforces the contract.
 */
export const test = base.extend<{ consoleErrors: string[] }>({
  consoleErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('console', (m) => {
        if (m.type() === 'error') errors.push(m.text());
      });
      page.on('pageerror', (e) => errors.push(String(e)));
      await use(errors);
      expect(errors, 'console errors').toEqual([]);
    },
    { auto: true },
  ],
});
export { expect };

export interface SignupOptions {
  email?: string;
  diet?: 'Vegetarian' | 'Jain' | 'Eggetarian' | 'Non-veg';
  allergens?: string[];
  budget?: string;
  city?: string;
}

let n = 0;

export async function signUp(page: Page, opts: SignupOptions = {}, start = START): Promise<string> {
  const email = opts.email ?? `diner${Date.now()}${n++}@example.in`;
  await page.goto(start);
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('correct horse');
  await page.getByRole('radio', { name: new RegExp(`^${opts.diet ?? 'Vegetarian'}`) }).check();
  for (const a of opts.allergens ?? []) await page.getByRole('checkbox', { name: a, exact: true }).check();
  if (opts.city) await page.getByLabel('City').selectOption(opts.city);
  if (opts.budget) await page.getByLabel('Usual budget (₹)').fill(opts.budget);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByLabel('Message Genie')).toBeVisible();
  return email;
}

export async function say(page: Page, text: string): Promise<void> {
  await expect(page.getByRole('button', { name: 'Send message' })).toBeVisible();
  await page.getByLabel('Message Genie').fill(text);
  await page.getByLabel('Message Genie').press('Enter');
  await expect(page.getByLabel('Message Genie')).toHaveValue('');
  // Wait for the reply to finish streaming.
  await expect(page.locator('.msg-assistant[aria-busy="true"]')).toHaveCount(0);
}

/** Request bodies the mock saw, newest last. */
export async function mockRequests(page: Page, path: string): Promise<unknown[]> {
  return page.evaluate((p) => (window.__twiggyMock?.requests ?? []).filter((r) => r.path === p).map((r) => r.body), path);
}

export const activePreview = (page: Page) => page.locator('[data-testid^="preview"][data-state="active"]');
