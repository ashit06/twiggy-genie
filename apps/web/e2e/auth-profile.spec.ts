import { START, expect, signUp, test } from './fixtures';

test('sign up validates, creates the profile and lands in chat', async ({ page }) => {
  await page.goto(START);
  await expect(page.getByRole('heading', { name: /It checks before it orders/ })).toBeVisible();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Enter a valid email address.')).toBeVisible();
  await expect(page.getByText('Use at least 8 characters.')).toBeVisible();
  await expect(page.getByText(/Pick a diet/)).toBeVisible();

  await signUp(page, { diet: 'Jain', allergens: ['Peanut', 'Gluten'], budget: '400', city: 'Pune' });
  const summary = page.getByLabel('Your profile');
  await expect(summary.getByText('Jain')).toBeVisible();
  await expect(summary.getByText('No Gluten, Peanut')).toBeVisible();
  await expect(summary.getByText('Budget ₹400')).toBeVisible();
  await expect(summary.getByText('Pune')).toBeVisible();
});

test('a taken email and a wrong password show clear errors; log out and back in', async ({ page }) => {
  const email = await signUp(page);
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByRole('button', { name: 'Log in' })).toBeVisible();

  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('correct horse');
  await page.getByRole('radio', { name: /^Vegetarian/ }).check();
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('alert')).toContainText('already exists');

  await page.getByRole('button', { name: 'Log in' }).click();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill('wrong password');
  await page.locator('form').getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('alert')).toContainText('do not match');
  await page.getByLabel('Password').fill('correct horse');
  await page.locator('form').getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByLabel('Message Genie')).toBeVisible();
});

test('profile edits save through the API and update the chat summary', async ({ page }) => {
  await signUp(page, { allergens: ['Peanut'] });
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Profile' }).click();
  await expect(page.getByRole('heading', { name: 'Your food profile' })).toBeVisible();
  const save = page.getByRole('button', { name: 'Save changes' });
  await expect(save).toBeDisabled();

  await page.getByLabel('Usual budget (₹)').fill('0');
  await save.click();
  await expect(page.getByText(/whole rupees above 0/)).toBeVisible();

  await page.getByLabel('Usual budget (₹)').fill('450');
  await page.getByRole('checkbox', { name: 'Dairy', exact: true }).check();
  await page.getByLabel('Anything else to avoid?').fill('fish');
  await page.getByRole('radio', { name: /^Eggetarian/ }).check();
  await save.click();
  await expect(page.getByRole('status')).toContainText('Profile saved');
  await expect(page.getByText('All changes saved.')).toBeVisible();

  const put = await page.evaluate(() => window.__twiggyMock!.requests.filter((r) => r.method === 'PUT').map((r) => r.body));
  expect(put.at(-1)).toMatchObject({ diet: 'eggetarian', budget: 450, allergens: ['peanut', 'dairy', 'fish'], city: 'Bengaluru' });

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Chat' }).click();
  const summary = page.getByLabel('Your profile');
  await expect(summary.getByText('Eggetarian')).toBeVisible();
  await expect(summary.getByText('No Dairy, Peanut, Fish')).toBeVisible();
  await expect(summary.getByText('Budget ₹450')).toBeVisible();
});
