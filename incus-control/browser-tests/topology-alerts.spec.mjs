import { test, expect } from '@playwright/test';
import { startDashboard } from './helpers/dashboard.mjs';

async function withSignals(page, scenario, action, { clock = false, failGraph = false } = {}) {
  const fixture = await startDashboard(scenario), errors = [], writes = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    if (clock) await page.clock.install();
    await page.goto(fixture.url); await page.locator('#login-user').fill('admin'); await page.locator('#login-pass').fill('pw');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click(); await expect(page.locator('#instances-tbody')).toContainText('test-vm');
    if (failGraph) await page.route('**/topology', route => route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Synthetic topology unavailable' }) }));
    page.on('request', request => { if (request.url().includes('/api/') && request.method() !== 'GET') writes.push(request.method()); });
    await page.locator('#nav-topology').click(); await expect(page.locator('#topo-health-source')).toContainText('Alert source:');
    await action(fixture); expect(errors).toEqual([]); expect(writes).toEqual([]);
    expect(fixture.stats().instanceActions).toEqual([]); expect(fixture.stats().memberActions).toEqual([]); expect(fixture.stats().snapshots).toEqual([]);
  } finally { await page.close(); await fixture.close(); }
}
const positions = page => page.locator('.topo-node').evaluateAll(nodes => nodes.map(node => [node.dataset.id, node.style.transform]));

test('alert badges and dependency details preserve member scope, inference choices and map positions', async ({ page }) => {
  await withSignals(page, 'topology-alerts', async () => {
    await page.locator('#tab-topology-map').click(); await expect(page.locator('.topo-alert-badge')).toHaveCount(2);
    await expect(page.locator('.topo-alert-badge circle').first()).toHaveCSS('fill', 'rgb(255, 23, 68)');
    await expect(page.locator('.topo-alert-badge text').first()).toHaveCSS('fill', 'rgb(255, 255, 255)');
    const before = await positions(page); await page.locator('#topo-show-alerts').uncheck(); await expect(page.locator('.topo-alert-badge')).toHaveCount(0);
    expect(await positions(page)).toEqual(before); await page.locator('#topo-show-alerts').check();
    await page.locator('#topo-node-jump').selectOption('inst:test-vm'); await expect(page.locator('#topo-sidebar')).toContainText('On prerequisites (1)');
    await expect(page.locator('#topo-sidebar')).toContainText('not a proven root cause');
    await page.locator('#topo-node-jump').selectOption('inst:other-vm'); await expect(page.locator('#topo-sidebar')).toContainText('On prerequisites (0)');
    await page.locator('#topo-node-jump').selectOption({ label: 'service: Public site' }); await expect(page.locator('#topo-sidebar')).toContainText('On prerequisites (2)');
    const forward = await page.locator('.topo-node-forward').getAttribute('data-id'); await page.locator('#topo-node-jump').selectOption(forward);
    await expect(page.locator('#topo-sidebar')).toContainText('On prerequisites (0)'); await page.locator('#topo-include-inferred').check(); await expect(page.locator('#topo-sidebar')).toContainText('On prerequisites (2)');
    await page.locator('[data-center-tab="health"]').click(); const health = page.locator('#center-health');
    await expect(health).toContainText('Resource signals (2)'); await expect(health).toContainText('Environment-level signals (1)'); await expect(health).toContainText('Unmatched signals (1)');
    await expect(health).not.toContainText('OTHER ENVIRONMENT'); await health.getByRole('button', { name: 'Inspect resource on map', exact: true }).first().click();
    await expect(page.locator('#center-map')).toHaveClass(/active/); await expect(page.locator('#topo-sidebar')).toContainText('Member pool pressure');
  });
});

test('stale alert observations remain visible with unconfirmed badges', async ({ page }) => {
  await withSignals(page, 'topology-alerts-stale', async () => {
    await expect(page.locator('#topo-health-source')).toContainText('Alert source: stale');
    await page.locator('#tab-topology-map').click(); await expect(page.locator('.topo-alert-unconfirmed')).toHaveCount(2);
    await expect(page.locator('.topo-alert-unconfirmed circle').first()).toHaveCSS('fill', 'rgb(23, 34, 63)');
    await expect(page.locator('.topo-alert-unconfirmed text').first()).toHaveCSS('fill', 'rgb(148, 163, 184)');
    await page.locator('[data-center-tab="health"]').click(); await expect(page.locator('#center-health')).toContainText('Member pool pressure');
  });
});

test('unavailable alert context preserves the graph and explicitly leaves alert health unknown', async ({ page }) => {
  await withSignals(page, 'topology-alerts-unavailable', async () => {
    await expect(page.locator('#topo-health-source')).toContainText('Alert source: unavailable');
    await page.locator('#tab-topology-map').click(); await expect(page.locator('.topo-node-instance')).toHaveCount(2); await expect(page.locator('.topo-alert-badge')).toHaveCount(0);
    await page.locator('[data-center-tab="health"]').click(); await expect(page.locator('#center-health')).toContainText('Resource alert state is unknown'); await expect(page.locator('#center-health')).not.toContainText('PRIVATE');
  });
});

test('cached environment alerts remain available if topology retrieval fails', async ({ page }) => {
  await withSignals(page, 'topology-alerts', async () => {
    await page.locator('[data-center-tab="health"]').click(); await expect(page.locator('#center-health')).toContainText('Environment API signal');
    await expect(page.locator('#center-health')).toContainText('Unmatched signals (3)');
    await page.locator('#tab-topology-map').click(); await expect(page.locator('.topo-node')).toHaveCount(0); await expect(page.locator('#topo-status')).toContainText('Synthetic topology unavailable');
  }, { failGraph: true });
});

test('signals age visibly without changing world positions or camera', async ({ page }) => {
  await withSignals(page, 'topology-alerts', async () => {
    await page.locator('#tab-topology-map').click(); await expect(page.locator('#topo-alert-source')).toContainText('Alert source: recent');
    await page.locator('#topo-node-jump').selectOption('inst:test-vm'); const before = await positions(page), camera = await page.locator('.topo-content').getAttribute('transform');
    await page.clock.setFixedTime(new Date(Date.now() + 4 * 60000)); await page.clock.fastForward(16000);
    await expect(page.locator('#topo-alert-source')).toContainText('Alert source: stale'); await expect(page.locator('.topo-alert-unconfirmed')).toHaveCount(2);
    expect(await positions(page)).toEqual(before); await expect(page.locator('.topo-content')).toHaveAttribute('transform', camera);
  }, { clock: true });
});
