import { existsSync } from 'node:fs';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

const localHeadlessShell = path.resolve(
  'tmp/pw-browsers/chromium_headless_shell-1259/chrome-headless-shell-linux64/chrome-headless-shell',
);
const localChromium = path.resolve('tmp/pw-browsers/chromium-1259/chrome-linux64/chrome');
const executablePath =
  process.env.BROOK_E2E_CHROMIUM ??
  (existsSync(localHeadlessShell)
    ? localHeadlessShell
    : existsSync(localChromium)
      ? localChromium
      : undefined);

export default defineConfig({
  testDir: './e2e',
  timeout: 180_000,
  expect: { timeout: 15_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    baseURL: 'http://127.0.0.1:8790',
    headless: true,
    viewport: { width: 1440, height: 1000 },
    locale: 'en-US',
    launchOptions: executablePath ? { executablePath } : {},
  },
  webServer: {
    command: 'node e2e/start-server.mjs',
    url: 'http://127.0.0.1:8790/api/health',
    timeout: 60_000,
    reuseExistingServer: false,
  },
});
