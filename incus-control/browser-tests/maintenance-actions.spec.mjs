import { test, expect } from '@playwright/test';
import { startDashboard } from './helpers/dashboard.mjs';

async function withActions(page, scenario, action, clock = false) {
  const fixture = await startDashboard(scenario), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    if (clock) await page.clock.install();
    await page.goto(fixture.url); await page.locator('#login-user').fill('admin'); await page.locator('#login-pass').fill('pw');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click(); await expect(page.locator('#instances-tbody')).toContainText('test-vm');
    await action(fixture); expect(errors).toEqual([]);
  } finally { await page.close(); await fixture.close(); }
}
async function fromPlan(page, nodeId, action) {
  await page.locator('#nav-topology').click(); await page.locator('#tab-topology-map').click();
  await page.locator('#topo-node-jump').selectOption(nodeId);
  await page.getByRole('button', { name: 'Plan maintenance', exact: true }).click();
  await expect(page.locator('#maintenance-status')).toContainText('Preview collected');
  await page.locator(`[data-maintenance-action="${action}"]`).click();
  await expect(page.locator('#maintenance-action-status')).toContainText('Review the impact');
}
async function acknowledge(page, name) {
  // A checked field in the previous, closed dialog can otherwise satisfy check().
  await expect(page.locator('#maintenance-action-dialog')).toBeVisible();
  await page.locator('#maintenance-action-ack').check(); await page.locator('#maintenance-action-name').fill(name);
  await expect(page.locator('#maintenance-action-continue')).toBeEnabled(); await page.locator('#maintenance-action-continue').click();
}

test('stop requires fresh review and existing final confirmation, with cancellation sending no action', async ({ page }) => {
  await withActions(page, 'topology-actions', async fixture => {
    await fromPlan(page, 'inst:test-vm', 'stop');
    await expect(page.locator('#maintenance-action-continue')).toBeDisabled();
    await page.locator('#maintenance-action-ack').check(); await page.locator('#maintenance-action-name').fill('wrong-name');
    await expect(page.locator('#maintenance-action-continue')).toBeDisabled();
    await page.locator('#maintenance-action-dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
    expect(fixture.stats().instanceActions).toEqual([]);
    await page.getByRole('button', { name: 'Plan maintenance', exact: true }).click();
    await expect(page.locator('#maintenance-status')).toContainText('Preview collected');
    await page.locator('[data-maintenance-action="stop"]').click(); await expect(page.locator('#maintenance-action-status')).toContainText('Review the impact');
    await acknowledge(page, 'test-vm'); await expect(page.locator('#protected-action-dialog')).toBeVisible();
    expect(fixture.stats().instanceActions).toEqual([]); expect(fixture.stats().snapshots).toEqual([]);
    await page.locator('#protected-action-anyway').click();
    await expect.poll(() => fixture.stats().instanceActions).toEqual([{ name: 'test-vm', action: 'stop' }]);
  });
});

test('restart retains recovery-first choice and submits exactly one reviewed action', async ({ page }) => {
  await withActions(page, 'topology-actions', async fixture => {
    await fromPlan(page, 'inst:test-vm', 'restart'); await acknowledge(page, 'test-vm');
    await page.locator('#protected-action-confirm').click();
    await expect.poll(() => fixture.stats().instanceActions).toEqual([{ name: 'test-vm', action: 'restart' }]);
    expect(fixture.stats().snapshots).toHaveLength(1); expect(fixture.stats().snapshots[0].name).toBe('test-vm');
  });
});

test('changed placement after review rejects the operation without acting', async ({ page }) => {
  await withActions(page, 'topology-actions', async fixture => {
    await fromPlan(page, 'inst:test-vm', 'stop'); await acknowledge(page, 'test-vm'); fixture.changePlacement('member-b');
    await page.locator('#protected-action-anyway').click();
    await expect(page.locator('#toast-region')).toContainText('Relevant conditions changed');
    expect(fixture.stats().instanceActions).toEqual([]);
  });
});

test('last-member evacuation keeps its additional typed guard after impact review', async ({ page }) => {
  await withActions(page, 'topology-last-member', async fixture => {
    await fromPlan(page, 'host:member-a', 'evacuate');
    await expect(page.locator('#maintenance-action-content')).toContainText('No other cluster member reports Online');
    await acknowledge(page, 'member-a'); await expect(page.locator('#evac-guard-dialog')).toBeVisible();
    await expect(page.locator('#evac-guard-confirm')).toBeDisabled(); expect(fixture.stats().memberActions).toEqual([]);
    await page.locator('#evac-guard-input').fill('member-a'); await page.locator('#evac-guard-confirm').click();
    await expect.poll(() => fixture.stats().memberActions).toEqual([{ name: 'member-a', action: 'evacuate' }]);
  });
});

test('expired review prevents advancing to final confirmation', async ({ page }) => {
  await withActions(page, 'topology-actions', async fixture => {
    await fromPlan(page, 'inst:test-vm', 'stop');
    await page.locator('#maintenance-action-ack').check(); await page.locator('#maintenance-action-name').fill('test-vm');
    await page.clock.setFixedTime(new Date(Date.now() + 6 * 60000)); await page.clock.fastForward(1500);
    await expect(page.locator('#maintenance-action-continue')).toBeDisabled();
    await expect(page.locator('#maintenance-action-status')).toContainText('review expired');
    expect(fixture.stats().instanceActions).toEqual([]);
  }, true);
});

test('existing workload row stop workflow opens the impact review first', async ({ page }) => {
  await withActions(page, 'topology-actions', async fixture => {
    await page.locator('#instances-tbody tr').filter({ hasText: 'test-vm' }).locator('.row-menu-btn').click();
    await page.locator('.row-menu').getByRole('button', { name: '■ Stop', exact: true }).click();
    await expect(page.locator('#maintenance-action-status')).toContainText('Review the impact');
    await expect(page.locator('#protected-action-dialog')).not.toBeVisible(); expect(fixture.stats().instanceActions).toEqual([]);
  });
});

test('conditions changing during recovery creation prevent the later maintenance action', async ({ page }) => {
  await withActions(page, 'topology-change-during-recovery', async fixture => {
    await fromPlan(page, 'inst:test-vm', 'restart'); await acknowledge(page, 'test-vm');
    await page.locator('#protected-action-confirm').click();
    await expect(page.locator('#toast-region')).toContainText('Relevant conditions changed');
    expect(fixture.stats().snapshots).toHaveLength(1);
    expect(fixture.stats().instanceActions).toEqual([]);
  });
});
