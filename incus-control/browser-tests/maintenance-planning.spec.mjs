import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { startDashboard } from './helpers/dashboard.mjs';

async function withPlanner(page, scenario, action) {
  const fixture = await startDashboard(scenario), errors = [], writes = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    if (scenario === 'topology-last-member') await page.clock.install();
    await page.goto(fixture.url); await page.locator('#login-user').fill('admin'); await page.locator('#login-pass').fill('pw');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('#instances-tbody')).toContainText('test-vm');
    await page.locator('#nav-topology').click(); await page.locator('#tab-topology-map').click();
    await expect(page.locator('#topo-node-jump')).toContainText('test-vm');
    page.on('request', req => { if (req.url().includes('/api/') && req.method() !== 'GET') writes.push(req.method() + ' ' + new URL(req.url()).pathname); });
    await action(fixture); expect(errors).toEqual([]); expect(writes).toEqual([]);
  } finally { await page.close(); await fixture.close(); }
}
async function openPlan(page, nodeId) {
  await page.locator('#topo-node-jump').selectOption(nodeId);
  await page.getByRole('button', { name: 'Plan maintenance', exact: true }).click();
  await expect(page.locator('#maintenance-status')).toContainText('Preview collected');
}

test('host planner shows dependencies and reported recovery, downloads personal notes and resets them on refresh', async ({ page }) => {
  await withPlanner(page, 'topology-recovery', async () => {
    await openPlan(page, 'host:member-a');
    const content = page.locator('#maintenance-content');
    await expect(content).toContainText('Workload baseline (1)'); await expect(content).toContainText('test-vm');
    await expect(content).not.toContainText('other-vm'); await expect(content).not.toContainText('PRIVATE');
    await expect(content).toContainText('Restore success remains unverified');
    await expect(page.locator('[data-maintenance-check="members"]')).toContainText('1 other member');
    await expect(page.locator('[data-maintenance-check="recovery"]')).toContainText('1 of 1');
    await content.locator('input[type="checkbox"]').first().check();
    const downloadEvent = page.waitForEvent('download'); await page.locator('#maintenance-download').click();
    const download = await downloadEvent, report = JSON.parse(await readFile(await download.path(), 'utf8'));
    expect(report.readOnly).toBe(true); expect(report.target.id).toBe('host:member-a');
    expect(report.checklist[0].items[0].userChecked).toBe(true); expect(JSON.stringify(report)).not.toContain('PRIVATE');
    await page.locator('#maintenance-refresh').click(); await expect(page.locator('#maintenance-status')).toContainText('Preview collected');
    await expect(content.locator('input[type="checkbox"]').first()).not.toBeChecked();
    await page.locator('#maintenance-close').click(); await expect(page.locator('#maintenance-dialog')).not.toBeVisible();
    await expect(page.locator('#topo-node-jump')).toHaveValue('host:member-a');
  });
});

test('workload plan hands the same target to Connection Doctor without executing tests', async ({ page }) => {
  await withPlanner(page, 'topology', async fixture => {
    await openPlan(page, 'inst:test-vm');
    await expect(page.locator('#maintenance-content')).toContainText('Workload baseline');
    await expect(page.locator('[data-maintenance-check="console"]')).toContainText('Unknown');
    await page.locator('#maintenance-doctor').click();
    await expect(page.locator('#maintenance-dialog')).not.toBeVisible();
    await expect(page.locator('#doctor-instance')).toHaveValue('test-vm');
    await expect(page.locator('#doctor-full-session')).not.toBeChecked();
    expect(fixture.stats().inputFrames).toBe(0);
  });
});

test('partial discovery, last-member limitations and absent recovery remain visible', async ({ page }) => {
  await withPlanner(page, 'topology-partial', async () => {
    await openPlan(page, 'host:member-a');
    await expect(page.locator('#maintenance-content')).toContainText('Inventory is incomplete');
    await expect(page.locator('#maintenance-content')).toContainText('Storage pools could not be loaded');
    await expect(page.locator('[data-maintenance-check="recovery"]')).toContainText('0 of 1');
  });
});

test('old previews get a visible freshness warning', async ({ page }) => {
  await withPlanner(page, 'topology-last-member', async () => {
    await openPlan(page, 'host:member-a');
    await expect(page.locator('[data-maintenance-check="members"]')).toContainText('No other member reports Online');
    await page.clock.setFixedTime(new Date(Date.now() + 6 * 60000)); await page.clock.fastForward(16000);
    await expect(page.locator('#maintenance-age')).toContainText('over five minutes old');
  });
});

test('closing a pending preview discards its late response', async ({ page }) => {
  await withPlanner(page, 'topology', async () => {
    let release, observed;
    const gate = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { observed = resolve; });
    await page.route('**/topology/maintenance-plan?**', async route => { const response = await route.fetch(); observed(); await gate; await route.fulfill({ response }).catch(() => {}); });
    await page.locator('#topo-node-jump').selectOption('host:member-a');
    await page.getByRole('button', { name: 'Plan maintenance', exact: true }).click(); await started;
    await page.locator('#maintenance-close').click(); release();
    await expect(page.locator('#maintenance-dialog')).not.toBeVisible();
    await expect(page.locator('#maintenance-content')).toBeEmpty();
    await page.unrouteAll({ behavior: 'wait' });
  });
});
