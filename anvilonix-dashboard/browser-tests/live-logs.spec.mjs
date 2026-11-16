import { test, expect } from '@playwright/test';
import { startLogDashboard } from './helpers/logs.mjs';

async function withViewer(page, action, options) {
    const fixture = await startLogDashboard(options), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    try {
        await page.goto(fixture.url + '/workspace/#infrastructure');
        await page.locator('#signin-form [name="username"]').fill('alice');
        await page.locator('#signin-form [name="password"]').fill('test-password');
        await page.locator('#signin-form button').click();
        await page.locator('[data-instance="lab"][data-name="web"]').first().click();
        await page.locator('[data-action-group="diagnostics"] summary').click();
        await page.locator('[data-native-boot]').click();
        await expect(page.locator('[data-boot-content]')).toContainText('boot line');
        await action(fixture);
        expect(errors).toEqual([]);
        expect(fixture.counts.input).toBe(0);
        expect(fixture.calls.filter(call => call.method !== 'GET')).toEqual([]);
    } finally { await page.close(); await fixture.close(); }
}
async function follow(page) {
    await page.locator('[data-follow-log]').click();
    await expect(page.locator('[data-follow-log]')).toHaveText('Pause live');
    await expect(page.locator('[data-boot-content]')).toContainText('live connection started');
}

test('console follow decodes split UTF-8, strips ANSI, searches locally and downloads retained text', async ({ page }) => {
    await withViewer(page, async fixture => {
        await follow(page);
        const unicode = Buffer.from('✓');
        fixture.send(Buffer.from('ERROR \x1b[3'));
        // Keep UTF-8 and ANSI fragmentation independent so invalid bytes are not invented.
        fixture.send(Buffer.from('1mcolored\x1b[0m\n'));
        fixture.send(Buffer.from('unicode ')); fixture.send(unicode.subarray(0, 1)); fixture.send(unicode.subarray(1));
        fixture.send(Buffer.from(' <script>alert(1)</script>\nnormal live line\n'));
        await expect(page.locator('[data-boot-content]')).toContainText('unicode ✓');
        await expect(page.locator('[data-boot-content]')).toContainText('<script>alert(1)</script>');
        await expect(page.locator('[data-boot-content] script')).toHaveCount(0);
        await page.locator('[data-log-search]').fill('normal');
        await expect(page.locator('[data-boot-content]')).toContainText('normal live line');
        await expect(page.locator('[data-boot-content]')).not.toContainText('boot line');
        const download = page.waitForEvent('download'); await page.locator('[data-download-log]').click();
        const stream = await (await download).createReadStream(); let text = '';
        for await (const chunk of stream) text += chunk.toString();
        expect(text).toContain('boot line'); expect(text).toContain('unicode ✓'); expect(text).not.toContain('\x1b');
    });
});

test('pause retains captured text and resume starts a new stream; source changes close follow', async ({ page }) => {
    await withViewer(page, async fixture => {
        await follow(page); fixture.send(Buffer.from('captured before pause\n'));
        await expect(page.locator('[data-boot-content]')).toContainText('captured before pause');
        await page.locator('[data-follow-log]').click();
        await expect.poll(() => fixture.counts.closed).toBe(1);
        await expect(page.locator('[data-log-status]')).toContainText('Paused');
        fixture.send(Buffer.from('not captured during pause\n'));
        await page.locator('[data-follow-log]').click();
        await expect(page.locator('[data-follow-log]')).toHaveText('Pause live');
        await expect.poll(() => fixture.counts.opened).toBe(2);
        fixture.send(Buffer.from('captured after resume\n'));
        await expect(page.locator('[data-boot-content]')).toContainText('captured before pause');
        await expect(page.locator('[data-boot-content]')).toContainText('captured after resume');
        await expect(page.locator('[data-boot-content]')).not.toContainText('not captured during pause');
        await page.locator('[data-boot-source]').selectOption('lxc.log');
        await expect.poll(() => fixture.counts.closed).toBe(2);
        await expect(page.locator('[data-boot-content]')).toHaveText('container startup snapshot\n');
        await expect(page.locator('[data-follow-log]')).toBeDisabled();
    });
});

test('large output stays bounded and upstream interruption offers explicit resume', async ({ page }) => {
    await withViewer(page, async fixture => {
        await follow(page);
        for (let i = 0; i < 4; i++) fixture.send(Buffer.from(`line ${i}:` + 'x'.repeat(20000) + '\n'));
        await expect(page.locator('[data-log-retention]')).toContainText('Earlier output was truncated');
        expect((await page.locator('[data-boot-content]').textContent()).length).toBeLessThanOrEqual(65536);
        fixture.disconnect();
        await expect(page.locator('[data-log-status]')).toContainText('disconnected');
        await expect(page.locator('[data-follow-log]')).toHaveText('Resume live');
        await page.setViewportSize({ width: 390, height: 844 });
        const layout = await page.locator('#workflow-dialog').evaluate(el => ({ client: el.clientWidth, scroll: el.scrollWidth }));
        expect(layout.scroll).toBeLessThanOrEqual(layout.client + 1);
    });
});

for (const exit of ['close', 'escape', 'navigation', 'logout', 'refresh sources']) {
    test(`${exit} closes the upstream console stream`, async ({ page }) => {
        await withViewer(page, async fixture => {
            await follow(page);
            if (exit === 'close') await page.getByRole('button', { name: 'Close workflow', exact: true }).click();
            if (exit === 'escape') await page.keyboard.press('Escape');
            if (exit === 'navigation') await page.evaluate(() => { location.hash = 'overview'; });
            if (exit === 'logout') await page.evaluate(() => document.querySelector('#signout').click());
            if (exit === 'refresh sources') await page.locator('[data-refresh-sources]').click();
            await expect.poll(() => fixture.counts.closed).toBe(1);
            if (exit !== 'refresh sources') await expect(page.locator('#workflow-dialog')).not.toBeVisible();
        });
    });
}

test('closing a pending snapshot read cannot reopen the old workflow', async ({ page }) => {
    await withViewer(page, async fixture => {
        fixture.delayRead(); await page.locator('[data-refresh-log]').click();
        await expect(page.locator('[data-log-status]')).toHaveText('Reading selected log…');
        await page.getByRole('button', { name: 'Close workflow', exact: true }).click();
        fixture.releaseRead();
        await expect(page.locator('#workflow-dialog')).not.toBeVisible();
        expect(fixture.counts.opened).toBe(0);
    });
});

test('stopped instances retain boot logs but cannot open a live console stream', async ({ page }) => {
    await withViewer(page, async fixture => {
        await page.locator('[data-follow-log]').click();
        await expect(page.locator('[data-log-status]')).toContainText('Start the instance before following');
        await expect(page.locator('[data-boot-content]')).toContainText('boot line');
        expect(fixture.counts.opened).toBe(0);
    }, { stopped: true });
});

for (const leave of ['close', 'source']) {
    test(`a late follow ticket cannot connect after ${leave}`, async ({ page }) => {
        await withViewer(page, async fixture => {
            fixture.delayFollow();
            await page.locator('[data-follow-log]').click();
            await expect(page.locator('[data-log-status]')).toHaveText('Connecting to live console output…');
            await expect.poll(() => fixture.calls.filter(call => call.path === '/api/servers/lab/instances/web').length).toBeGreaterThan(0);
            if (leave === 'close') await page.getByRole('button', { name: 'Close workflow', exact: true }).click();
            else { await page.locator('[data-boot-source]').selectOption('lxc.log'); await expect(page.locator('[data-boot-content]')).toContainText('container startup snapshot'); }
            fixture.releaseFollow();
            // A subsequent authenticated read lets the canceled request finish on the server.
            await page.request.get(fixture.url + '/healthz');
            expect(fixture.counts.opened).toBe(0); expect(fixture.counts.follow).toBe(0);
        });
    });
}
