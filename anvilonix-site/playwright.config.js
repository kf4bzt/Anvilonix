import { defineConfig } from '@playwright/test';

// Browser smoke test for the overview page. The web server writes the build
// metadata first, so the footer line has the same input a real image gets.
const PORT = 8090;

export default defineConfig({
  testDir: './browser-tests',
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: [['list'], ['junit', { outputFile: 'test-results/browser-junit.xml' }]],
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: `node build-info.cjs && PORT=${PORT} node server.js`,
    url: `http://127.0.0.1:${PORT}/healthz`,
    reuseExistingServer: false,
    timeout: 20000,
  },
});
