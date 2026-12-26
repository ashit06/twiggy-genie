import { expect, signUp, test } from './fixtures';

test('connect your assistant: copy the URL, create a token shown once, revoke it', async ({ page, context, baseURL }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: baseURL! });
  await signUp(page);
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Connect' }).click();
  await expect(page.getByRole('heading', { name: 'Connect your assistant' })).toBeVisible();

  const url = page.getByLabel('MCP server URL');
  await expect(url).toHaveValue(`${baseURL}/mcp`);
  await page.getByRole('button', { name: 'Copy' }).first().click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(`${baseURL}/mcp`);
  await expect(page.getByRole('status')).toContainText('MCP server URL copied');

  await expect(page.getByText('No tokens yet.')).toBeVisible();
  await page.getByLabel('Token name').fill('Claude on my laptop');
  await page.getByRole('button', { name: 'Create token' }).click();
  const token = page.getByLabel('Your new token');
  await expect(token).toHaveValue(/^twg_[0-9a-f]{48}$/);
  const plain = await token.inputValue();
  await expect(page.getByText(/shown only once/)).toBeVisible();
  await expect(page.locator('.snippet')).toContainText(`Bearer ${plain}`);
  await page.getByRole('button', { name: 'Cursor' }).click();
  await expect(page.locator('.snippet')).toContainText('"url"');
  await page.getByRole('button', { name: 'Copy configuration' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(plain);

  // Claude Desktop: the snippet must be valid JSON in the form mcp-remote needs.
  await page.getByRole('button', { name: 'Claude Desktop' }).click();
  const desktop = JSON.parse((await page.locator('.snippet').textContent())!) as { mcpServers: { twiggy: { args: string[]; env: Record<string, string> } } };
  expect(desktop.mcpServers.twiggy.args).toEqual(['-y', 'mcp-remote', `${baseURL}/mcp`, '--header', 'Authorization:${TWIGGY_AUTH}', '--no-oauth']);
  expect(desktop.mcpServers.twiggy.env).toEqual({ TWIGGY_AUTH: `Bearer ${plain}` });

  // Shown once: a reload lists the token but never its value again.
  await page.reload();
  await expect(page.getByText('Claude on my laptop')).toBeVisible();
  await expect(page.getByLabel('Your new token')).toHaveCount(0);
  await expect(page.locator('body')).not.toContainText(plain);

  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Revoke Claude on my laptop' }).click();
  await expect(page.getByText('No active tokens.')).toBeVisible();
  await page.getByText('Past tokens (1)').click();
  await expect(page.locator('.past-tokens')).toContainText('Claude on my laptop');
  await expect(page.locator('.past-tokens')).toContainText('Revoked');
  await expect(page.locator('.past-tokens').getByRole('button')).toHaveCount(0);
});

test('token expiry: presets, a custom time, never, and it moves to past tokens when time is up', async ({ page }) => {
  await page.clock.install();
  await signUp(page);
  await page.goto('/connect');
  const expiry = page.getByLabel('Expires after');
  const create = page.getByRole('button', { name: 'Create token' });
  await expect(expiry).toHaveValue('30d');
  await expect(page.getByText(/Stops working by itself on/)).toBeVisible();

  await expiry.selectOption('never');
  await expect(page.getByText('Works until you revoke it.')).toBeVisible();
  await page.getByLabel('Token name').fill('Forever');
  await create.click();
  const active = page.locator('section', { has: page.getByRole('heading', { name: 'Active tokens' }) });
  await expect(active.locator('li', { hasText: 'Forever' })).toContainText('never expires');

  await expiry.selectOption('custom');
  await page.getByLabel('Amount').fill('13');
  await page.getByLabel('Unit').selectOption('months');
  await expect(page.getByText('Pick a whole number, up to 1 year.')).toBeVisible();
  await expect(create).toBeDisabled();
  await page.getByLabel('Amount').fill('5');
  await page.getByLabel('Unit').selectOption('minutes');
  await page.getByLabel('Token name').fill('Short demo');
  await create.click();
  await expect(active.locator('li', { hasText: 'Short demo' })).toContainText('expires');

  // On a phone the form stays as wide as the text around it.
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 375, height: 812 });
  const right = async (sel: string) => page.locator(sel).evaluate((el) => Math.round(el.getBoundingClientRect().right));
  expect(await right('#token-label')).toBeLessThanOrEqual(await right('#token-expiry-hint'));
  await page.setViewportSize(desktop);

  await page.clock.fastForward('06:00');
  await expect(page.getByText('Past tokens (1)')).toBeVisible();
  await page.getByText('Past tokens (1)').click();
  await expect(page.locator('.past-tokens')).toContainText('Short demo');
  await expect(page.locator('.past-tokens')).toContainText('Expired');
  await expect(page.getByRole('button', { name: 'Revoke Forever' })).toBeVisible();
});
