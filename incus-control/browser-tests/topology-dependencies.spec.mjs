import { test, expect } from '@playwright/test';
import { startDashboard } from './helpers/dashboard.mjs';

async function withTopology(page, scenario, action) {
  const fixture = await startDashboard(scenario), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(fixture.url);
    await page.locator('#login-user').fill('admin'); await page.locator('#login-pass').fill('pw');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('#instances-tbody')).toContainText('test-vm');
    await page.locator('#nav-topology').click();
    await expect(page.locator('#topology-view')).not.toBeVisible();
    await page.locator('#tab-topology-map').click();
    await expect(page.locator('#topology-view')).toBeVisible();
    await expect(page.locator('#topo-node-jump')).toContainText('test-vm');
    await action(fixture); expect(errors).toEqual([]);
  } finally { await page.close(); await fixture.close(); }
}
const node = (page, id) => page.locator(`.topo-node[data-id=${JSON.stringify(id)}]`);

test('impact stays on the selected member and preserves map positions on hover and selection', async ({ page }) => {
  await withTopology(page, 'topology', async () => {
    const positions = await page.locator('.topo-node').evaluateAll(nodes => nodes.map(n => [n.dataset.id, n.style.transform]));
    await page.locator('#topo-node-jump').selectOption('host:member-a');
    await page.locator('#topo-impact').click();
    await expect(node(page, 'inst:test-vm')).toHaveClass(/topo-node-affected/);
    await expect(node(page, 'inst:other-vm')).toHaveClass(/topo-node-muted/);
    await expect(node(page, 'pool:shared')).toHaveClass(/topo-node-muted/);
    await expect(page.locator('#topo-sidebar')).toContainText('Potentially affected (1)');
    await page.locator('#topo-reset').click();
    await node(page, 'inst:test-vm').hover();
    expect(await page.locator('.topo-node').evaluateAll(nodes => nodes.map(n => [n.dataset.id, n.style.transform]))).toEqual(positions);
    await page.locator('#topo-include-inferred').check();
    await expect(page.locator('.topo-node-forward')).toHaveClass(/topo-node-affected/);
    await expect(page.locator('#topo-sidebar')).toContainText('Inferred paths are included');
    await page.locator('#topo-include-inferred').uncheck();
    await expect(page.locator('.topo-node-forward')).toHaveClass(/topo-node-muted/);
  });
});

test('administrator can declare, persist, edit, and remove service dependencies', async ({ page }) => {
  await withTopology(page, 'topology', async () => {
    await page.locator('#topo-node-jump').selectOption('inst:test-vm');
    await page.locator('#topo-add-service').click();
    await page.locator('#topo-service-label').fill('Public site'); await page.locator('#topo-service-url').fill('https://site.example.com');
    await page.locator('#topo-service-save').click();
    await expect(page.locator('#topo-service-dialog')).not.toBeVisible();
    await expect(page.locator('#topo-sidebar')).toContainText('Public site');
    await expect(page.getByRole('link', { name: 'Open service URL' })).toHaveAttribute('rel', 'noopener noreferrer');
    await page.getByRole('button', { name: 'Edit declaration', exact: true }).click();
    await page.locator('#topo-service-label').fill('Updated site'); await page.locator('#topo-service-save').click();
    await expect(page.locator('#topo-sidebar')).toContainText('Updated site');
    await page.locator('#topo-refresh').click();
    await expect(page.locator('#topo-node-jump')).toContainText('Updated site');
    const serviceId = await page.locator('.topo-node-service').getAttribute('data-id');
    await page.locator('#topo-node-jump').selectOption('host:member-a'); await page.locator('#topo-impact').click();
    await expect(node(page, serviceId)).toHaveClass(/topo-node-affected/);
    await page.locator('#topo-node-jump').selectOption(serviceId);
    await page.getByRole('button', { name: 'Remove declaration', exact: true }).click();
    await page.locator('#confirm-dialog-ok').click();
    await expect(page.locator('.topo-node-service')).toHaveCount(0);
    await expect(node(page, 'inst:test-vm')).toHaveCount(1);
  });
});

test('failed pool discovery leaves workloads and explicit unknown pool references visible', async ({ page }) => {
  await withTopology(page, 'topology-partial', async () => {
    await expect(page.locator('#topo-status')).toContainText('Storage pools could not be loaded');
    await expect(node(page, 'pool:shared')).toHaveClass(/topo-node-unknown/);
    await page.locator('#topo-node-jump').selectOption('pool:shared');
    await expect(page.locator('#topo-sidebar')).toContainText('live details or availability are not confirmed');
    await expect(page.locator('#topo-sidebar')).toContainText('Potentially affected (2)');
  });
});

test('Map has its own tab and preserves the graph across workspace tabs', async ({ page }) => {
  await withTopology(page, 'topology', async () => {
    await expect(page.locator('[data-center-tab]')).toHaveText(['Overview', 'Map', 'Health', 'Resources', 'Maintenance history', 'Actions', 'Jarvis AI', 'GitOps Audit']);
    await page.locator('#topo-node-jump').selectOption('host:member-a');
    await page.locator('#topo-impact').click();
    const camera = await page.locator('.topo-content').getAttribute('transform');
    await page.locator('[data-center-tab="overview"]').click();
    await expect(page.locator('#topology-view')).not.toBeVisible();
    await expect(page.locator('#center-overview')).toContainText('Infrastructure Topology');
    await page.locator('[data-center-tab="health"]').click();
    await expect(page.locator('#topology-view')).not.toBeVisible();
    await page.locator('#tab-topology-map').click();
    await expect(page.locator('#topology-view')).toBeVisible();
    await expect(page.locator('#topo-impact')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('.topo-content')).toHaveAttribute('transform', camera);
    await page.locator('#nav-topology').click();
    await expect(page.locator('#topology-view')).not.toBeVisible();
    await page.locator('#tab-topology-map').click();
    await expect(page.locator('.topo-node-instance')).toHaveCount(2);
    await page.locator('#nav-networks').click();
    await expect(page.locator('#tab-topology-map')).not.toBeVisible();
    await expect(page.locator('#topology-view')).not.toBeVisible();
  });
});


test('map uses evidence colors, cyan card selection, amber impact, and reduced motion', async ({ page }) => {
  await withTopology(page, 'topology', async () => {
    await expect(page.locator('#topo-container')).toHaveCSS('background-color', 'rgb(6, 9, 19)');
    await expect(page.locator('#topo-container')).toHaveCSS('background-image', /radial-gradient/);
    await expect(page.locator('.topo-node-card').first()).toHaveCSS('fill', 'rgb(14, 21, 40)');
    await expect(page.locator('.topo-evidence-observed').first()).toHaveCSS('stroke', 'rgb(0, 240, 255)');
    await expect(page.locator('.topo-evidence-observed').first()).toHaveCSS('opacity', '0.8');
    await expect(page.locator('.topo-evidence-inferred').first()).toHaveCSS('stroke', 'rgb(168, 85, 247)');
    await expect(page.locator('.topo-evidence-inferred').first()).toHaveCSS('stroke-dasharray', '2px, 4px');
    await expect(page.locator('.topo-legend')).toContainText('Freshness or coverage unconfirmed');
    await page.locator('#topo-node-jump').selectOption('host:member-a');
    await expect(node(page, 'host:member-a').locator('.topo-node-card')).toHaveCSS('stroke', 'rgb(0, 240, 255)');
    await expect(page.locator('.topo-sidebar-confidence')).toContainText('—/100');
    await page.locator('#topo-impact').click();
    await expect(page.locator('.topo-impact-edge').first()).toHaveCSS('stroke', 'rgb(255, 171, 0)');
    await expect(page.locator('.topo-impact-edge').first()).toHaveCSS('animation-name', 'topo-impact-pulse');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(page.locator('.topo-impact-edge').first()).toHaveCSS('animation-name', 'none');
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.locator('#topo-main')).toHaveCSS('flex-direction', 'column');
    const widths = await page.locator('#topo-main').evaluate(el => ({ viewport: el.clientWidth, sidebar: el.querySelector('#topo-sidebar').getBoundingClientRect().width }));
    expect(widths.sidebar).toBeLessThanOrEqual(widths.viewport + 1);
  });
});

test('declared edges match the legend and Jarvis analysis passes selected context', async ({ page }) => {
  await withTopology(page, 'topology', async () => {
    await page.locator('#topo-node-jump').selectOption('inst:test-vm');
    await page.locator('#topo-add-service').click();
    await page.locator('#topo-service-label').fill('GitLab runner');
    await page.locator('#topo-service-save').click();
    await expect(page.locator('.topo-evidence-declared').first()).toHaveCSS('stroke', 'rgb(59, 130, 246)');
    await expect(page.locator('.topo-evidence-declared').first()).toHaveCSS('stroke-dasharray', '6px, 4px');
    await page.evaluate(async () => { (await import('/ui/state.js')).appState.assistantEnabled = true; });
    await page.locator('#topo-node-jump').selectOption('host:member-a');
    await expect(page.locator('#topo-analyze')).toBeEnabled();
    await page.route('**/api/assistant/chat/stream', route => route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: {"done":true}\n\n' }));
    const request = page.waitForRequest(req => req.url().endsWith('/api/assistant/chat/stream') && req.method() === 'POST');
    await page.locator('#topo-analyze').click();
    const body = (await request).postDataJSON();
    expect(JSON.stringify(body)).toContain('member-a');
    expect(JSON.stringify(body)).toContain('Do not treat reachability as an outage prediction');
  });
});
