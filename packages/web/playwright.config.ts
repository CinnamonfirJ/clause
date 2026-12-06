/**
 * Browser end-to-end tests against the real running stack (local Hardhat chain + escrow + Tap02Processor +
 * gateway + FX seller + Vite). Run from the repo root:  npm run test:browser
 *
 * Uses the system Microsoft Edge (channel "msedge") so no browser download is needed; set PW_CHANNEL=chrome or
 * PW_CHANNEL=chromium (after `npx playwright install chromium`) on other machines.
 * If http://localhost:5173 is already serving (npm run dev), it is reused; otherwise `npm run dev` is started.
 */
import { defineConfig } from '@playwright/test';

const channel = process.env.PW_CHANNEL ?? (process.platform === 'win32' ? 'msedge' : 'chrome');

export default defineConfig({
  testDir: './e2e',
  timeout: 120_000,
  expect: { timeout: 30_000 },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list']],
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:5173',
    channel: channel === 'chromium' ? undefined : channel,
    trace: 'retain-on-failure',
    viewport: { width: 1280, height: 860 },
  },
  webServer: {
    command: 'node ../../scripts/dev.mjs',
    url: 'http://localhost:5173',
    reuseExistingServer: true,
    timeout: 180_000,
  },
});
