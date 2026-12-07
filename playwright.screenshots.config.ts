// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { defineConfig, devices } from '@playwright/test';
import { APP_URL, CONTROL_URL, RESULTS_DIR } from './e2e/harness/addresses.js';

/**
 * The dashboard's screenshots in docs/images, taken by `npm run docs:screenshots` against the
 * built factory with the same harness as the browser tests: a fake Azure DevOps and a scripted
 * agent, so every picture shows made-up projects and work items. Run `npm run build` first.
 * They are not tests, and nothing runs them on a pull request. See docs/publishing.md.
 */
export default defineConfig({
  testDir: './e2e/screenshots',
  testMatch: '**/*.shots.ts',
  outputDir: `${RESULTS_DIR}/screenshots`,
  // One server, set up once from its first run: the pictures are taken in order.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 120_000,
  expect: { timeout: 15_000 },
  reporter: [['list']],
  globalTeardown: './e2e/support/global-teardown.ts',
  use: {
    ...devices['Desktop Chrome'],
    baseURL: APP_URL,
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    colorScheme: 'light',
    timezoneId: 'UTC',
    locale: 'en-GB',
  },
  webServer: {
    command: 'npx tsx e2e/harness/server.ts',
    url: `${CONTROL_URL}/ready`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
