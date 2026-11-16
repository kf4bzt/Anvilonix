import { defineConfig } from '@playwright/test';

export default defineConfig({
    testDir: './browser-tests',
    testMatch: '**/*.spec.mjs',
    fullyParallel: true,
    forbidOnly: !!process.env.CI,
    retries: 0,
    workers: process.env.CI ? 2 : undefined,
    timeout: 30000,
    reporter: [['list'], ['html', { open: 'never' }], ['junit', { outputFile: 'test-results/browser-junit.xml' }]],
    use: {
        browserName: 'chromium',
        viewport: { width: 1440, height: 1000 },
        launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
            ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH } : {},
        trace: 'retain-on-failure',
        screenshot: 'only-on-failure',
    },
});
