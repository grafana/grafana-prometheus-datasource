import type { PluginOptions } from '@grafana/plugin-e2e';
import { defineConfig, devices } from '@playwright/test';
import { dirname } from 'node:path';

const pluginE2eAuth = `${dirname(require.resolve('@grafana/plugin-e2e'))}/auth`;

// The nightly Cloud run (.github/workflows/cron.yml) sets GRAFANA_URL. Each test there opens a fresh
// browser context against a shared, contended instance, so it gets higher polling ceilings and one worker.
const isCloudRun = !!process.env.GRAFANA_URL;

/**
 * Read environment variables from file.
 * https://github.com/motdotla/dotenv
 */
// require('dotenv').config();

/**
 * See https://playwright.dev/docs/test-configuration.
 */
export default defineConfig<PluginOptions>({
  testDir: './tests',
  /* Run tests in files in parallel */
  fullyParallel: true,
  /* Fail the build on CI if you accidentally left test.only in the source code. */
  forbidOnly: !!process.env.CI,
  /* Retry on CI only */
  retries: process.env.CI ? 2 : 0,
  /* Opt out of parallel tests on the shared Cloud instance. */
  workers: isCloudRun ? 1 : undefined,
  /* Polling ceilings, not sleeps: a fast run is unaffected. */
  timeout: isCloudRun ? 90_000 : 30_000,
  expect: { timeout: isCloudRun ? 30_000 : 5_000 },
  /* Reporter to use. See https://playwright.dev/docs/test-reporters */
  reporter: 'html',
  /* Shared settings for all the projects below. See https://playwright.dev/docs/api/class-testoptions. */
  use: {
    /* Base URL to use in actions like `await page.goto('/')`. */
    baseURL: process.env.GRAFANA_URL || 'http://localhost:3000',

    /* Collect trace when retrying the failed test. See https://playwright.dev/docs/trace-viewer */
    trace: 'on-first-retry',
  },

  /* Configure projects for major browsers */
  projects: [
    // 1. Login to Grafana and store the cookie on disk for use in other tests.
    {
      name: 'auth',
      testDir: pluginE2eAuth,
      testMatch: [/.*\.js/],
      // The login sends the administrator password, and a trace keeps request bodies, so a retried login
      // would write the password into a trace.
      use: { trace: 'off' },
    },
    // 2. Run tests in Google Chrome. Every test will start authenticated as admin user.
    {
      name: 'chromium',
      use: {
        ...devices['Desktop Chrome'],
        // On Cloud the administrator isn't always `admin`. Bench provides it as GRAFANA_ADMIN_USER.
        storageState: `playwright/.auth/${process.env.GRAFANA_ADMIN_USER || 'admin'}.json`,
      },
      dependencies: ['auth'],
    },
  ],
});
