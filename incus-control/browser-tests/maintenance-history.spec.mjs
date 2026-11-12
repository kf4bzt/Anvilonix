import { test, expect } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { startDashboard } from './helpers/dashboard.mjs';

async function signIn(page, fixture) {
  await page.goto(fixture.url); await page.locator('#login-user').fill('admin'); await page.locator('#login-pass').fill('pw');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click(); await expect(page.locator('#instances-tbody')).toContainText('test-vm');
}
async function perform(page, action) {
  await page.locator('#nav-topology').click(); await page.locator('#tab-topology-map').click();
  await page.locator('#topo-node-jump').selectOption('inst:test-vm'); await page.getByRole('button', { name: 'Plan maintenance', exact: true }).click();
  await expect(page.locator('#maintenance-status')).toContainText('Preview collected'); await page.locator(`[data-maintenance-action="${action}"]`).click();
  await expect(page.locator('#maintenance-action-status')).toContainText('Review the impact');
  await page.locator('#maintenance-action-ack').check(); await page.locator('#maintenance-action-name').fill('test-vm'); await page.locator('#maintenance-action-continue').click();
  await page.locator('#protected-action-anyway').click();
  await expect(page.locator('#maintenance-run-status')).toContainText('Record loaded');
}
async function withHistory(page, scenario, action) {
  const fixture = await startDashboard(scenario), errors = []; page.on('pageerror', error => errors.push(error.message));
  try { await signIn(page, fixture); await action(fixture); expect(errors).toEqual([]); }
  finally { await page.close(); await fixture.close(); }
}

test('stop follow-up keeps request, observed state and persisted manual notes separate across reloads', async ({ page }) => {
  await withHistory(page, 'topology-history', async fixture => {
    await perform(page, 'stop');
    await expect(page.locator('#maintenance-run-content')).toContainText('Not checked');
    await expect(page.locator('#maintenance-run-content')).toContainText('Request returned successfully; service recovery is not established');
    await page.locator('#maintenance-run-verify').click(); await expect(page.locator('#maintenance-run-status')).toContainText('State observation saved');
    await expect(page.locator('#maintenance-run-content')).toContainText('Stopped state observed');
    await page.locator('#maintenance-note-applications').check(); await page.locator('#maintenance-note-text').fill('Planned downtime verified by operator.');
    await page.getByRole('button', { name: 'Save verification notes', exact: true }).click(); await expect(page.locator('#maintenance-run-status')).toContainText('notes saved');
    const downloadEvent = page.waitForEvent('download'); await page.locator('#maintenance-run-download').click();
    const download = await downloadEvent, record = JSON.parse(await readFile(await download.path(), 'utf8'));
    expect(record.requestOutcome).toBe('returned'); expect(record.notes.checks.applications).toBe(true); expect(record.verification.summary).toBe('expected-state-observed'); expect(record.serverIdentity).toBeUndefined();
    await page.locator('#maintenance-run-close').click();
    await page.reload(); await expect(page.locator('#instances-tbody')).toContainText('test-vm'); await page.locator('#nav-topology').click();
    await page.getByRole('button', { name: 'Maintenance history', exact: true }).click();
    await page.getByRole('button', { name: 'View follow-up', exact: true }).click(); await expect(page.locator('#maintenance-run-status')).toContainText('Record loaded');
    await expect(page.locator('#maintenance-note-text')).toHaveValue('Planned downtime verified by operator.'); await expect(page.locator('#maintenance-note-applications')).toBeChecked();
    expect(fixture.stats().instanceActions).toEqual([{ name: 'test-vm', action: 'stop' }]);
  });
});

test('restart verification does not claim reboot proof or application recovery and preserves unsaved notes', async ({ page }) => {
  await withHistory(page, 'topology-history', async fixture => {
    await perform(page, 'restart'); await page.locator('#maintenance-note-text').fill('Still checking the service.');
    await page.locator('#maintenance-run-verify').click(); await expect(page.locator('#maintenance-run-status')).toContainText('State observation saved');
    await expect(page.locator('#maintenance-run-content')).toContainText('does not prove a new boot or application recovery');
    await expect(page.locator('#maintenance-note-text')).toHaveValue('Still checking the service.');
    await expect(page.locator('#maintenance-note-applications')).not.toBeChecked(); expect(fixture.stats().instanceActions).toHaveLength(1);
  });
});

test('unconfirmed request outcome remains in history and verification never retries it', async ({ page }) => {
  await withHistory(page, 'topology-history-failure', async fixture => {
    await perform(page, 'restart'); await expect(page.locator('#maintenance-run-content')).toContainText('outcome is unknown');
    await page.locator('#maintenance-run-verify').click(); await expect(page.locator('#maintenance-run-status')).toContainText('State observation saved');
    await expect(page.locator('#maintenance-run-content')).toContainText('outcome is unknown');
    expect(fixture.stats().instanceActions).toHaveLength(1);
  });
});
