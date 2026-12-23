import { defineConfig } from '@playwright/test';

// Browser tests against the REAL server (integrator, Phase 2): the production
// web build served by apps/server, SERVICES=real (the default) on a fresh
// in-memory PGlite, LLM_PROVIDER=mock (a deterministic rule-based model, not
// an LLM; no network). Installed Chrome (channel "chrome"), no downloads.
// The mock-backed specs in ./e2e keep their own config (playwright.config.ts).
// SCREENSHOT_DIR, when set, receives screenshots of the main screens.
const PORT = Number(process.env.WEB_E2E_REAL_PORT ?? 5399);

export default defineConfig({
  testDir: './e2e-real',
  outputDir: './test-results-real',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 90_000,
  expect: { timeout: 10_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    channel: 'chrome',
    headless: true,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    locale: 'en-IN',
    timezoneId: 'Asia/Kolkata',
  },
  projects: [
    { name: 'desktop', use: { viewport: { width: 1440, height: 900 } }, grepInvert: /@mobile/ },
    { name: 'mobile', use: { viewport: { width: 375, height: 812 }, isMobile: true, hasTouch: true }, grep: /@mobile/ },
  ],
  webServer: {
    command: 'cd ../.. && npm run build -w @twiggy/web && node --import tsx apps/server/src/main.ts --local',
    url: `http://127.0.0.1:${PORT}/readyz`,
    reuseExistingServer: false,
    timeout: 180_000,
    stdout: 'pipe',
    env: {
      PORT: String(PORT),
      HOST: '127.0.0.1',
      SERVICES: 'real',
      LLM_PROVIDER: 'mock',
      SIM_STAGE_SECONDS: '2',
      DATABASE_URL: '',
      DEMO_EMAIL: '',
      DEMO_PASSWORD: '',
    },
  },
});
