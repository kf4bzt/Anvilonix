import { test, expect } from '@playwright/test';
import { startDashboard } from './helpers/dashboard.mjs';

async function signIn(page, fixture) {
  await page.goto(fixture.url);
  await page.locator('#login-user').fill('admin');
  await page.locator('#login-pass').fill('pw');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.locator('#app')).toBeVisible();
  await expect(page.locator('#instances-tbody')).toContainText('test-vm');
}
async function doctor(page, fullMode) {
  await page.locator('#nav-connection-doctor').click();
  await page.locator('#doctor-instance').selectOption('test-vm');
  if (fullMode) {
    await page.locator('#doctor-full-session').check();
    await page.locator('#doctor-session-mode').selectOption(fullMode);
  }
}
async function run(page) {
  await page.locator('#doctor-run').click();
  await expect(page.locator('#doctor-run')).toBeEnabled({ timeout: 20000 });
  await expect(page.locator('#doctor-checked-at')).toContainText('Checked');
}
const stage = (page, label) => page.locator('.doctor-stage').filter({ has: page.getByRole('heading', { name: label, exact: true }) });
async function withDashboard(page, scenario, action) {
  const fixture = await startDashboard(scenario);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await signIn(page, fixture);
    await action(fixture);
    expect(errors).toEqual([]);
  } finally { await page.close(); await fixture.close(); }
}

for (const scenario of ['healthy', 'blocked', 'certificate', 'agent']) {
  test(`Connection Doctor isolates ${scenario} through the real proxy and app`, async ({ page }) => {
    await withDashboard(page, scenario, async fixture => {
      await doctor(page);
      await expect(page.locator('#doctor-full-session')).not.toBeChecked();
      await run(page);
      await expect(page.locator('.doctor-stage')).toHaveCount(7);
      if (scenario === 'healthy') {
        await expect(page.locator('.doctor-stage.passed')).toHaveCount(6);
      } else if (scenario === 'blocked') {
        await expect(stage(page, 'Browser → proxy → dashboard')).toHaveClass(/failed/);
        await expect(stage(page, 'Browser → proxy → dashboard')).toContainText('Websockets Support and save');
        await expect(stage(page, 'Guest execution')).toHaveClass(/passed/);
      } else if (scenario === 'certificate') {
        await expect(stage(page, 'Dashboard → Incus API')).toHaveClass(/failed/);
        await expect(stage(page, 'Guest execution')).toHaveClass(/skipped/);
      } else {
        await expect(stage(page, 'Browser → proxy → dashboard')).toHaveClass(/passed/);
        await expect(stage(page, 'Guest execution')).toHaveClass(/failed/);
      }
      await expect(stage(page, 'Interactive console session')).toHaveClass(/skipped/);
      const report = page.locator('#doctor-report');
      for (const privateValue of ['PRIVATE', fixture.serverId, '127.0.0.1', 'incus-control-connection-ok', 'doctor-ping:']) {
        await expect(report).not.toContainText(privateValue);
      }
    });
  });
}

test('optional shell test verifies both channels, guest response and resize, then releases the session', async ({ page }) => {
  await withDashboard(page, 'healthy', async fixture => {
    await doctor(page, 'shell');
    await run(page);
    await expect(stage(page, 'Interactive console session')).toHaveClass(/passed/);
    await expect(page.locator('#doctor-report')).toContainText('console_session_verified');
    await expect.poll(fixture.busy).toBe(false);
    await expect.poll(() => fixture.stats().cancelledOperations).toBeGreaterThan(0);
  });
});

test('optional serial test sends no guest input and reports its limits', async ({ page }) => {
  await withDashboard(page, 'healthy', async fixture => {
    await doctor(page, 'serial');
    await run(page);
    await expect(stage(page, 'Interactive console session')).toHaveClass(/warning/);
    await expect(page.locator('#doctor-report')).toContainText('serial_channels_open');
    expect(fixture.stats().inputFrames).toBe(0);
    await expect.poll(fixture.busy).toBe(false);
  });
});

test('full session test refuses to interrupt an active console', async ({ page }) => {
  await withDashboard(page, 'healthy', async fixture => {
    await page.locator('.row-console').first().click();
    await expect(page.locator('#console-status')).toHaveText('Shell connected.');
    await page.locator('#console-diagnose').click();
    await page.locator('#doctor-full-session').check();
    await page.locator('#doctor-session-mode').selectOption('shell');
    await run(page);
    await expect(stage(page, 'Interactive console session')).toHaveClass(/warning/);
    await expect(page.locator('#doctor-report')).toContainText('console_session_busy');
    expect(fixture.busy()).toBe(true);
    await page.locator('#doctor-close').click();
    await expect(page.locator('#console-status')).toHaveText('Shell connected.');
    await page.locator('#console-close').click();
    await expect.poll(fixture.busy).toBe(false);
  });
});

for (const scenario of ['blocked', 'console-failure']) {
  test(`${scenario} console failures prominently offer diagnosis for the same instance`, async ({ page }) => {
    await withDashboard(page, scenario, async () => {
      await page.locator('.row-console').first().click();
      await expect(page.locator('#console-doctor-prompt')).toBeVisible();
      await page.locator('#console-run-doctor').click();
      await expect(page.locator('#connection-doctor-dialog')).toBeVisible();
      await expect(page.locator('#doctor-instance')).toHaveValue('test-vm');
      await expect(page.locator('#doctor-summary')).toContainText('why this console');
      await expect(page.locator('#doctor-checked-at')).toBeEmpty();
    });
  });
}

test('adding a server offers a setup check without running probes automatically', async ({ page }) => {
  await withDashboard(page, 'healthy', async () => {
    await page.locator('.server-menu > summary').click();
    await page.locator('#add-server').click();
    await page.locator('#s-name').fill('New environment');
    await page.locator('#s-url').fill('https://setup.invalid:8443');
    await page.locator('#s-fp').fill('AA');
    await page.locator('#server-form button[value="default"]').click();
    await expect(page.locator('#connection-doctor-dialog')).toBeVisible();
    await expect(page.locator('#doctor-target')).toContainText('New environment');
    await expect(page.locator('#doctor-summary')).toContainText('Server added');
    await expect(page.locator('#doctor-instance')).toHaveValue('');
    await expect(page.locator('#doctor-full-session')).not.toBeChecked();
    await expect(page.locator('#doctor-full-session')).toBeDisabled();
    await expect(page.locator('#doctor-checked-at')).toBeEmpty();
  });
});


test('closing the Doctor cancels a pending full-session test and leaves no stale result', async ({ page }) => {
  await withDashboard(page, 'hang', async fixture => {
    await doctor(page, 'shell');
    await page.locator('#doctor-run').click();
    await expect.poll(() => fixture.stats().inputFrames).toBeGreaterThan(0);
    await page.locator('#doctor-close').click();
    await expect.poll(fixture.busy).toBe(false);
    await expect.poll(() => fixture.stats().cancelledOperations).toBeGreaterThan(0);
    await page.locator('#nav-connection-doctor').click();
    await expect(page.locator('#doctor-checked-at')).toBeEmpty();
    await expect(page.locator('#doctor-copy')).toBeDisabled();
    await expect(page.locator('#doctor-full-session')).not.toBeChecked();
  });
});
