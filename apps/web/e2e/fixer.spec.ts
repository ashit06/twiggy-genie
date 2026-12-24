import { activePreview, expect, say, signUp, test } from './fixtures';

// Regression tests for the web module review findings.

test('a profile change that the items break blocks an open preview and never claims "Free of" what it contains', async ({ page }) => {
  await signUp(page, { allergens: ['Peanut'] });
  await say(page, 'north indian under 350');
  const card = page.locator('[data-testid="preview"]').last();
  await expect(card).toHaveAttribute('data-state', 'active');
  await expect(card.locator('.preview-items')).toContainText('Paneer');
  await expect(card).toContainText('Contains: Dairy');

  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Profile' }).click();
  await page.getByRole('checkbox', { name: 'Dairy', exact: true }).check();
  await page.getByRole('button', { name: 'Save changes' }).click();
  await expect(page.getByRole('status')).toContainText('Profile saved');
  await page.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Chat' }).click();

  await expect(card).toHaveAttribute('data-state', 'blocked');
  await expect(card.getByRole('button', { name: /^Confirm/ })).toHaveCount(0);
  await expect(card.getByTestId('preview-allergens')).toHaveText('Does not fit your profile');
  await expect(card).not.toContainText(/Free of[^·]*Dairy/);
  await expect(card).toContainText('no longer fits: contains Dairy');
  await expect(activePreview(page)).toHaveCount(0);
});

test('a spoken message that finishes while a reply is streaming is kept in the box, not lost', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    class FakeRecognition {
      lang = '';
      interimResults = false;
      continuous = false;
      maxAlternatives = 1;
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        w.__finish = () => {
          const result = Object.assign([{ transcript: 'make it two' }], { isFinal: true });
          this.onresult?.({ resultIndex: 0, results: [result] });
          this.onend?.();
        };
      }
      stop() {}
      abort() {}
    }
    w.SpeechRecognition = FakeRecognition;
    w.webkitSpeechRecognition = FakeRecognition;
  });
  await signUp(page, {}, '/?mockDelay=300&mockStage=1');
  await page.getByRole('button', { name: 'Speak your order' }).click();
  await page.getByLabel('Message Genie').fill('north indian under 350');
  await page.getByLabel('Message Genie').press('Enter');
  await expect(page.locator('.msg-assistant[aria-busy="true"]')).toHaveCount(1);
  await page.evaluate(() => (window as unknown as { __finish: () => void }).__finish());

  await expect(page.getByLabel('Message Genie')).toHaveValue('make it two');
  await expect(page.getByText('Genie is still replying. Your words are in the box')).toBeVisible();
  await expect(page.locator('.msg-assistant[aria-busy="true"]')).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('.msg-user')).toHaveCount(1);
  await page.getByRole('button', { name: 'Send message' }).click();
  await expect(page.locator('.msg-user')).toHaveCount(2);
  await expect(page.locator('.msg-user').last()).toContainText('make it two');
});

test('a refresh during the confirm stream keeps the confirm message and says the reply was cut off', async ({ page }) => {
  await signUp(page);
  await say(page, 'north indian under 350');
  // Slow the mock stream down for the confirmation only (the transcript survives this reload).
  await page.goto('/?mockDelay=400&mockStage=1');
  await expect(activePreview(page)).toHaveCount(1);
  await activePreview(page).getByRole('button', { name: /^Confirm/ }).click();
  await expect(page.locator('.msg-assistant[aria-busy="true"]')).toHaveCount(1);
  await page.reload();

  await expect(page.locator('.msg-user').last()).toContainText('Confirm order');
  const cut = page.getByTestId('chat-error').last();
  await expect(cut).toContainText('interrupted by a page refresh');
  await expect(cut).toContainText('Check Orders');
  // A confirmation is never re-sent automatically.
  await expect(cut.getByRole('button', { name: 'Try again' })).toHaveCount(0);
});
