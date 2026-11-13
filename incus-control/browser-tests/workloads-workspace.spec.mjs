import { test, expect } from '@playwright/test';
import { startDashboard } from './helpers/dashboard.mjs';

async function withWorkloads(page, action) {
  const fixture = await startDashboard(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(fixture.url); await page.locator('#login-user').fill('admin'); await page.locator('#login-pass').fill('pw');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('#instances-tbody')).toContainText('test-vm');
    await page.locator('.nav-subitem[data-cat="all"]').click();
    await page.evaluate(async () => {
      (await import('/ui/widgets.js')).dashboardPoller.stop();
      const { appState, confidenceByInstance, recoveryHealthByInstance } = await import('/ui/state.js');
      const base = appState.currentInstances[0];
      appState.currentInstances = [
        { ...base, name: 'api-01', category: 'container', type: 'container', status: 'Running', host: 'member-a', ipv4: '10.0.0.10' },
        { ...base, name: 'test-vm', category: 'vm', type: 'virtual-machine', status: 'Running', host: 'member-b', ipv4: '10.0.0.11' },
        { ...base, name: 'paused-01', category: 'container', type: 'container', status: 'Stopped', host: 'member-a' },
        { ...base, name: 'worker-oci', category: 'oci', type: 'container', status: 'Frozen', host: 'member-b' },
      ];
      confidenceByInstance.clear(); recoveryHealthByInstance.clear();
      for (const [name, score] of [['api-01',96],['test-vm',68],['paused-01',92],['worker-oci',81]]) confidenceByInstance.set(name, { score, label: score >= 90 ? 'Excellent' : 'Needs attention' });
      recoveryHealthByInstance.set('api-01', { score: 95, state: 'Protected', newest: Date.now() - 2 * 3600000 });
      recoveryHealthByInstance.set('test-vm', { score: 60, state: 'Needs attention', newest: Date.now() - 14 * 86400000 });
      recoveryHealthByInstance.set('paused-01', { score: 85, state: 'Protected', newest: Date.now() - 3 * 3600000 });
      (await import('/ui/instances.js')).renderInstances();
    });
    await action(fixture); expect(errors).toEqual([]);
  } finally { await page.close(); await fixture.close(); }
}
const row = (page, name) => page.locator('#instances-tbody tr').filter({ has: page.locator('.inst-name', { hasText: new RegExp(`^${name}$`) }) });
const names = page => page.locator('#instances-tbody .inst-name').allTextContents();

test('workspace shows live summary, type badges, recovery ages and independent health status', async ({ page }) => {
  await withWorkloads(page, async () => {
    await expect(page.locator('#workload-total')).toHaveText('4');
    await expect(page.locator('#workload-running')).toHaveText('2');
    await expect(page.locator('#workload-stopped')).toHaveText('1');
    await expect(page.locator('#workload-attention')).toHaveText('2');
    await expect(row(page, 'api-01').locator('.workload-type-badge')).toHaveText('CT');
    await expect(row(page, 'test-vm').locator('.workload-type-badge')).toHaveCSS('color', 'rgb(168, 85, 247)');
    await expect(row(page, 'api-01').locator('.recovery-shield')).toHaveText('Protected (2h ago)');
    await expect(row(page, 'test-vm').locator('.recovery-shield')).toHaveText('Needs attention (14d ago)');
    await expect(row(page, 'api-01').locator('.confidence-pill')).toHaveText('96/100');
    await expect(row(page, 'test-vm').locator('.status-pill')).toHaveText('Running');
    await expect(row(page, 'test-vm').locator('.workload-attention-badge')).toBeVisible();
    await expect(row(page, 'api-01').locator('.workload-attention-badge')).not.toBeVisible();
    await expect(row(page, 'api-01').locator('.col-cpu')).toBeVisible();
    await expect(page.locator('#workloads-workspace #new-instance')).toHaveText('+ New instance');
  });
});

test('status pills, health, category and search filters compose without calling frozen workloads stopped', async ({ page }) => {
  await withWorkloads(page, async () => {
    await page.locator('[data-status-filter="stopped"]').click();
    expect(await names(page)).toEqual(['paused-01']);
    await expect(page.locator('[data-status-filter="stopped"]')).toHaveAttribute('aria-pressed','true');
    await page.locator('[data-status-filter="running"]').click();
    expect(await names(page)).toEqual(['api-01','test-vm']);
    await page.locator('#attention-filter').click(); expect(await names(page)).toEqual(['test-vm']);
    await page.locator('#attention-filter').click();
    await page.locator('[data-status-filter="all"]').click();
    await page.locator('#cat-tabs [data-cat="container"]').click();
    await expect(page.locator('#workload-total')).toHaveText('2');
    expect(await names(page)).toEqual(['api-01','paused-01']);
    await page.locator('#instance-search').fill('paused'); expect(await names(page)).toEqual(['paused-01']);
    await page.locator('#instance-search').fill('');
    await page.locator('#cat-tabs [data-cat="vm"]').click();
    await expect(page.locator('#workload-total')).toHaveText('1');
    await expect(page.locator('#new-instance')).toHaveText('+ New virtual machine');
    expect(await names(page)).toEqual(['test-vm']);
  });
});

test('selection reveals bulk toolbar and typed delete remains cancelable without writes', async ({ page }) => {
  await withWorkloads(page, async fixture => {
    const writes = [];
    page.on('request', request => { if (request.url().includes('/instances/') && request.method() !== 'GET') writes.push(request.method()); });
    await row(page, 'api-01').locator('.row-check').check();
    await expect(page.locator('#bulk-count')).toHaveText('1 selected');
    for (const action of ['start','stop','snapshot','move','delete']) await expect(page.locator(`[data-bulk="${action}"]`)).toBeVisible();
    await page.locator('[data-bulk="delete"]').click();
    await expect(page.locator('#bulk-confirm-dialog')).toBeVisible();
    await expect(page.locator('#bulk-confirm-list')).toHaveText('api-01');
    await expect(page.locator('#bulk-confirm-go')).toBeDisabled();
    await page.locator('#bulk-confirm-input').fill('wrong'); await expect(page.locator('#bulk-confirm-go')).toBeDisabled();
    await page.locator('#bulk-confirm-input').fill('1'); await expect(page.locator('#bulk-confirm-go')).toBeEnabled();
    await page.locator('#bulk-confirm-cancel').click();
    expect(writes).toEqual([]); expect(fixture.stats().instanceActions).toEqual([]);
    await page.locator('#bulk-clear').click(); await expect(page.locator('#bulk-bar')).not.toBeVisible();
  });
});

test('background updates preserve row identity and the workspace hides on other destinations', async ({ page }) => {
  await withWorkloads(page, async () => {
    await row(page, 'test-vm').evaluate(el => { window.workloadRow = el; });
    await page.evaluate(async () => {
      const { confidenceByInstance } = await import('/ui/state.js');
      confidenceByInstance.set('test-vm', { score: 96, label: 'Excellent' });
      (await import('/ui/instances.js')).renderInstances();
    });
    expect(await row(page, 'test-vm').evaluate(el => el === window.workloadRow)).toBe(true);
    await expect(row(page, 'test-vm').locator('.confidence-pill')).toHaveText('96/100');
    await page.locator('#nav-topology').click(); await expect(page.locator('#workloads-workspace')).not.toBeVisible();
    await page.locator('#tab-topology-map').click(); await expect(page.locator('#topology-view')).toBeVisible();
    await page.locator('#nav-dashboard').click(); await expect(page.locator('#workloads-workspace')).toBeVisible();
    await expect(page.locator('#workload-hero')).not.toBeVisible();
    await expect(page.locator('#new-instance')).toBeVisible();
  });
});

test('mobile cards retain selection, attention and recovery information without page overflow', async ({ page }) => {
  await withWorkloads(page, async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('.instances-table-wrap')).not.toBeVisible();
    await expect(page.locator('#instances-cards')).toBeVisible();
    const card = page.locator('.instance-card[data-instance-name="test-vm"]');
    await expect(card).toContainText('68/100'); await expect(card).toContainText('Needs attention (14d ago)');
    await card.locator('.row-check').check(); await expect(page.locator('#bulk-bar')).toBeVisible();
    const width = await page.locator('#workloads-workspace').evaluate(el => ({ client:el.clientWidth, scroll:el.scrollWidth }));
    expect(width.scroll).toBeLessThanOrEqual(width.client+1);
  });
});
