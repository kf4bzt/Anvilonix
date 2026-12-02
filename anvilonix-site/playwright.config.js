import { defineConfig } from '@playwright/test';

// Browser tests for the overview page. By default the local server is started
// from source. CI also runs this suite against a built image, where SITE_URL
// points at the container and no web server should be started.
const PORT = 8090;
const baseURL = process.env.SITE_URL || `http://127.0.0.1:${PORT}`;

export default defineConfig({
  testDir: './browser-tests',
  workers: 1,
  forbidOnly: !!process.env.CI,
  reporter: [['list'], ['junit', { outputFile: 'test-results/browser-junit.xml' }]],
  // Screenshots live next to the tests so a visual change is reviewable in the
  // diff. The platform suffix keeps a baseline from being reused across OSes.
  snapshotPathTemplate: '{testDir}/__screenshots__/{arg}-{platform}{ext}',
  expect: {
    toHaveScreenshot: {
      animations: 'disabled',
      caret: 'hide',
      maxDiffPixelRatio: 0.02,
      threshold: 0.25,
    },
  },
  use: {
    baseURL,
    colorScheme: 'dark',
    deviceScaleFactor: 1,
    reducedMotion: 'reduce',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  webServer: process.env.SITE_URL
    ? undefined
    : {
        command: `node build-info.cjs && PORT=${PORT} node server.js`,
        url: `http://127.0.0.1:${PORT}/healthz`,
        reuseExistingServer: false,
        timeout: 20000,
      },
});
