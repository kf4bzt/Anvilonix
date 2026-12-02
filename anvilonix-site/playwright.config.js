import { defineConfig } from '@playwright/test';

// Browser smoke test for the overview page. The web server writes the build
// metadata first, so the footer line has the same input a real image gets.
export default defineConfig({
  testDir: './browser-tests',
  testMatch: '**/*.spec.mjs',
  fullyParallel: false,
  forbidOnly: !!process.env.CI,
  retries: 0,
  workers: 1,
  timeout: 30000,
  reporter: [['list'], ['junit', { outputFile: 'test-results/browser-junit.xml' }]],
  use: {
    baseURL: 'http://127.0.0.1:8090',
    browserName: 'chromium',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'node build-info.cjs && PORT=8090 node server.js',
    url: 'http://127.0.0.1:8090/healthz',
    reuseExistingServer: false,
    timeout: 20000,
  },
});
