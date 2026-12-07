// Copyright 2026 Michael Liang
// SPDX-License-Identifier: Apache-2.0
import { defineConfig, devices } from '@playwright/test';
import { APP_URL, CONTROL_URL, RESULTS_DIR } from './e2e/harness/addresses.js';

/**
 * The browser end-to-end tests: a real Chromium against the built factory, which
 * `e2e/harness/server.ts` starts with a fake Azure DevOps and a scripted agent. Run
 * `npm run build` first. See docs/testing.md.
 */
export default defineConfig({
  testDir: './e2e',
  // Named *.spec.ts so that Vitest and the lint rule for unit tests leave them alone.
  testMatch: '**/*.spec.ts',
  // Screenshots and traces of failed tests. The server log is beside it, in e2e/results.
  outputDir: `${RESULTS_DIR}/tests`,
  // One server holds the state every test works on, so the tests run one at a time.
  workers: 1,
  fullyParallel: false,
  // A failure is a failure: nothing is retried.
  retries: 0,
  forbidOnly: Boolean(process.env.CI ?? process.env.TF_BUILD),
  timeout: 30_000,
  // The Jobs screen reloads every five seconds, so a new job can take that long to show.
  expect: { timeout: 10_000 },
  reporter: [['list']],
  globalTeardown: './e2e/support/global-teardown.ts',
  use: {
    baseURL: APP_URL,
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  projects: [
    // First-run setup needs a server with no account yet, so it runs before everything else.
    { name: 'first-run', testMatch: '**/first-run.spec.ts', use: { ...devices['Desktop Chrome'] } },
    { name: 'dashboard', testIgnore: '**/first-run.spec.ts', dependencies: ['first-run'], use: { ...devices['Desktop Chrome'] } },
  ],
  webServer: {
    command: 'npx tsx e2e/harness/server.ts',
    url: `${CONTROL_URL}/ready`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'pipe',
    stderr: 'pipe',
  },
});
