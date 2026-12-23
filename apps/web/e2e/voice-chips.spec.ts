import { expect, START, say, signUp, test } from './fixtures';

test('voice input sends the transcript, and replies can be read aloud', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    w.__spoken = [] as string[];
    class FakeRecognition {
      lang = '';
      interimResults = false;
      continuous = false;
      maxAlternatives = 1;
      onresult: ((e: unknown) => void) | null = null;
      onerror: ((e: unknown) => void) | null = null;
      onend: (() => void) | null = null;
      start() {
        setTimeout(() => {
          const result = Object.assign([{ transcript: 'north indian under 350' }], { isFinal: true });
          this.onresult?.({ resultIndex: 0, results: [result] });
          this.onend?.();
        }, 50);
      }
      stop() {}
      abort() {}
    }
    w.SpeechRecognition = FakeRecognition;
    w.webkitSpeechRecognition = FakeRecognition;
    const synth = window.speechSynthesis;
    synth.speak = (u: SpeechSynthesisUtterance) => void (w.__spoken as string[]).push(u.text);
  });
  await signUp(page);
  await page.getByRole('button', { name: 'Read replies aloud' }).click();
  await expect(page.getByRole('button', { name: 'Read replies aloud' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Speak your order' }).click();
  const user = page.locator('.msg-user').last();
  await expect(user).toContainText('north indian under 350');
  await expect(user).toContainText('spoken');
  await expect(page.locator('[data-testid="preview"][data-state="active"]')).toHaveCount(1);
  await expect.poll(() => page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken.length)).toBe(1);
  const spoken = await page.evaluate(() => (window as unknown as { __spoken: string[] }).__spoken[0]);
  expect(spoken).toContain('rupees');
  expect(spoken).not.toMatch(/[*₹]/);
});

test('voice controls are hidden where the browser has no speech support', async ({ page }) => {
  await page.addInitScript(() => {
    const w = window as unknown as Record<string, unknown>;
    delete w.SpeechRecognition;
    delete w.webkitSpeechRecognition;
    Object.defineProperty(window, 'speechSynthesis', { value: undefined, configurable: true });
    delete w.speechSynthesis;
    delete w.SpeechSynthesisUtterance;
  });
  await signUp(page);
  await expect(page.getByLabel('Message Genie')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Speak your order' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Read replies aloud' })).toHaveCount(0);
  await say(page, 'north indian under 350');
});

test('B3: suggestion chips follow the time of day in India', async ({ page }) => {
  // 08:00 IST = 02:30 UTC.
  await page.clock.setFixedTime(new Date('2026-12-23T02:30:00Z'));
  await signUp(page);
  await expect(page.getByRole('heading', { name: 'Good morning. Breakfast?' })).toBeVisible();
  const chips = page.getByRole('list', { name: 'Suggestions for this time of day' });
  await expect(chips.getByRole('button')).toHaveCount(3);
  await chips.getByRole('button', { name: 'Light South Indian breakfast' }).click();
  await expect(page.locator('.msg-user').last()).toContainText('Something light and South Indian for breakfast');
});

test('B3: dinner chips at 20:00 IST', async ({ page }) => {
  await page.clock.setFixedTime(new Date('2026-12-23T14:30:00Z'));
  await page.goto(START);
  await signUp(page);
  await expect(page.getByRole('heading', { name: 'Dinner plans?' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Spicy dinner under ₹300' })).toBeVisible();
});
