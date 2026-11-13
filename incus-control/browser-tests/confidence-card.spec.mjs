import { test, expect } from '@playwright/test';
import { startDashboard } from './helpers/dashboard.mjs';

const confidence = () => ({
  score: 86, label: 'Good', workloadCount: 3,
  categories: { state: 94, recovery: 72, host: 98, storage: 88, network: 91, resources: 81 },
  recommendations: [{ workload: 'test-vm', title: 'Enable scheduled snapshots', text: 'Configure a schedule for this workload.', signal: 'recovery', potentialGain: 8, estimatedMinutes: 5 }],
  placementRisk: { message: 'All workloads are on member-a. Review placement.' },
});

async function render(page, infrastructure, assistantEnabled = false) {
  await page.evaluate(async ({ infrastructure, assistantEnabled }) => {
    const { appState } = await import('/ui/state.js');
    appState.confidenceData = { infrastructure, workloads: [] };
    appState.assistantEnabled = assistantEnabled;
    (await import('/ui/alerts.js')).renderConfidence();
  }, { infrastructure, assistantEnabled });
}

async function withCard(page, action) {
  const fixture = await startDashboard(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.goto(fixture.url);
    await page.locator('#login-user').fill('admin'); await page.locator('#login-pass').fill('pw');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('#instances-tbody')).toContainText('test-vm');
    await page.evaluate(async () => { (await import('/ui/widgets.js')).dashboardPoller.stop(); });
    await page.locator('#strip-confidence-btn').click();
    await expect(page.locator('#infrastructure-confidence')).toBeVisible();
    await action(fixture);
    expect(errors).toEqual([]);
    expect(fixture.stats().instanceActions).toEqual([]);
    expect(fixture.stats().memberActions).toEqual([]);
  } finally { await page.close(); await fixture.close(); }
}

test('confidence card renders live radial score, six colored pillars and explainable advice', async ({ page }) => {
  await withCard(page, async () => {
    await render(page, confidence());
    await expect(page.locator('#confidence-score')).toHaveText('86');
    await expect(page.locator('#confidence-gauge-score')).toHaveText('86');
    await expect(page.locator('.confidence-gauge-progress')).toHaveCSS('stroke-dashoffset', /^(?:calc\()?14px\)?$/);
    await expect(page.locator('.confidence-score-pill')).toHaveCSS('box-shadow', /12px/);
    await expect(page.locator('.confidence-category-grid article')).toHaveCount(6);
    for (const [key, value] of Object.entries(confidence().categories)) await expect(page.locator(`#confidence-${key}`)).toHaveText(`${value}%`);
    await expect(page.locator('#confidence-state')).toHaveCSS('color', 'rgb(0, 230, 118)');
    await expect(page.locator('#confidence-recovery')).toHaveCSS('color', 'rgb(255, 171, 0)');
    await expect(page.locator('#confidence-storage')).toHaveCSS('color', 'rgb(0, 240, 255)');
    await expect(page.locator('#confidence-resources')).toHaveCSS('color', 'rgb(59, 130, 246)');
    await expect(page.locator('#confidence-placement-risk')).toContainText('All workloads are on member-a');
    await expect(page.locator('#confidence-advisor-message')).toContainText('Enable scheduled snapshots');
    await expect(page.locator('#confidence-jarvis')).toBeDisabled();
    await page.locator('#confidence-why').click();
    await expect(page.locator('#confidence-details')).toContainText('rounded mean');
    await expect(page.locator('#confidence-details')).toContainText('off-site backup and maintenance');
    await expect(page.locator('#confidence-why')).toHaveAttribute('aria-expanded', 'true');
    await page.locator('#confidence-why').click();
    await expect(page.locator('#confidence-details')).not.toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    const layout = await page.locator('#infrastructure-confidence').evaluate(el => ({ width: el.clientWidth, scroll: el.scrollWidth, columns: getComputedStyle(el.querySelector('.confidence-category-grid')).gridTemplateColumns.split(' ').length }));
    expect(layout.columns).toBe(2); expect(layout.scroll).toBeLessThanOrEqual(layout.width + 1);
  });
});

test('missing confidence clears stale scores, recommendations, placement risk and actions', async ({ page }) => {
  await withCard(page, async () => {
    await render(page, confidence(), true);
    await page.locator('#confidence-why').click();
    await render(page, null, true);
    await expect(page.locator('#confidence-score')).toHaveText('—');
    await expect(page.locator('#confidence-gauge-score')).toHaveText('—');
    await expect(page.locator('#confidence-label')).toHaveText('Unavailable');
    await expect(page.locator('.confidence-gauge-progress')).toHaveCSS('opacity', '0');
    await expect(page.locator('.confidence-category-grid strong')).toHaveText(['—','—','—','—','—','—']);
    await expect(page.locator('#confidence-placement-risk')).not.toBeVisible();
    await expect(page.locator('#confidence-details')).not.toBeVisible();
    await expect(page.locator('#confidence-advisor-message')).not.toContainText('Enable scheduled snapshots');
    await expect(page.locator('#confidence-why')).toBeDisabled();
    await expect(page.locator('#confidence-jarvis')).toBeDisabled();
  });
});

test('zero and unknown pillar values remain distinct and advisor text stays escaped', async ({ page }) => {
  await withCard(page, async () => {
    const data = confidence(); data.score = 0; data.label = 'At risk';
    data.categories = { recovery: 0 }; data.placementRisk = null;
    data.recommendations[0].text = '<img src=x onerror=alert(1)>';
    await render(page, data, true);
    await expect(page.locator('#confidence-score')).toHaveText('0');
    await expect(page.locator('#confidence-recovery')).toHaveText('0%');
    await expect(page.locator('#confidence-recovery')).toHaveCSS('color', 'rgb(255, 23, 68)');
    await expect(page.locator('#confidence-state')).toHaveText('—');
    await expect(page.locator('#confidence-advisor-message')).toContainText('<img src=x');
    await expect(page.locator('#confidence-advisor-message img')).toHaveCount(0);
    await expect(page.locator('#confidence-placement-risk')).not.toBeVisible();
    data.recommendations = []; await render(page, data, true);
    await expect(page.locator('#confidence-jarvis')).toBeDisabled();
  });
});

test('Jarvis fix button sends the current recommendation as a proposal with approval context', async ({ page }) => {
  await withCard(page, async () => {
    await render(page, confidence(), true);
    await expect(page.locator('#confidence-jarvis')).toBeEnabled();
    await expect(page.locator('#confidence-jarvis')).toHaveCSS('background-image', /linear-gradient/);
    await page.route('**/api/assistant/chat/stream', route => route.fulfill({ status: 200, contentType: 'text/event-stream', body: 'data: {"done":true}\n\n' }));
    const request = page.waitForRequest(req => req.url().endsWith('/api/assistant/chat/stream') && req.method() === 'POST');
    await page.locator('#confidence-jarvis').click();
    const body = (await request).postDataJSON();
    expect(JSON.stringify(body)).toContain('Enable scheduled snapshots');
    expect(JSON.stringify(body)).toContain('existing approval flow before changes');
  });
});
