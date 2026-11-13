import { test, expect } from '@playwright/test';
import { startDashboard } from './helpers/dashboard.mjs';

async function withJarvis(page, action) {
  const fixture = await startDashboard(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await page.route('**/api/assistant/status', route => route.fulfill({ json: { enabled: true } }));
    await page.goto(fixture.url);
    await page.locator('#login-user').fill('admin'); await page.locator('#login-pass').fill('pw');
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.locator('#jarvis-launcher')).toBeVisible();
    await page.locator('#jarvis-launcher').click();
    await action(fixture);
    expect(errors).toEqual([]);
    expect(fixture.stats().instanceActions).toEqual([]);
    expect(fixture.stats().memberActions).toEqual([]);
    expect(fixture.stats().snapshots).toEqual([]);
  } finally { await page.close(); await fixture.close(); }
}
const done = (reply, pendingAction) => `data: ${JSON.stringify({ type: 'done', reply, pendingAction })}\n\n`;
const proposal = { id: 'example-snapshot', description: 'Create a milestone snapshot for test-vm', rollback: 'The snapshot can be removed after verification.' };
async function send(page, text) {
  await page.locator('#jarvis-input').fill(text);
  await page.locator('#jarvis-form').getByRole('button', { name: 'Send', exact: true }).click();
}

test('quick prompts draft without sending, then stream a distinct assistant response safely', async ({ page }) => {
  await withJarvis(page, async () => {
    const requests = [];
    await page.route('**/api/assistant/chat/stream', route => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify({ type: 'token', text: 'Checking snapshot coverage…' })}\n\n` + done('Review **snapshot coverage** for `test-vm`. <img src=x onerror=alert(1)>') });
    });
    await expect(page.locator('.jarvis-ops-badge')).toHaveText('AI Ops');
    await page.getByRole('button', { name: 'Audit stale snapshots', exact: true }).click();
    await expect(page.locator('#jarvis-input')).toHaveValue(/Audit stale snapshots/);
    expect(requests).toHaveLength(0);
    await expect(page.locator('#jarvis-input')).toBeFocused();
    await expect(page.locator('#jarvis-form')).toHaveCSS('border-top-color', 'rgb(236, 72, 153)');
    await page.locator('#jarvis-form').getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.locator('.jarvis-msg-assistant')).toContainText('snapshot coverage');
    await expect(page.locator('.jarvis-msg-head')).toHaveText('Jarvis Analysis');
    await expect(page.locator('.jarvis-msg-assistant img')).toHaveCount(0);
    await expect(page.locator('.jarvis-msg-user')).toHaveCSS('background-color', 'rgb(23, 34, 63)');
    await expect(page.locator('.jarvis-msg-assistant')).toHaveCSS('background-color', 'rgb(6, 9, 19)');
    expect(requests).toHaveLength(1);
    await page.getByRole('button', { name: 'Explain topology alerts', exact: true }).click();
    await expect(page.locator('#jarvis-input')).toHaveValue(/Explain topology alerts/);
    expect(requests).toHaveLength(1);
  });
});

test('proposal cards nest inside the assistant reply and Explain makes no approval request', async ({ page }) => {
  await withJarvis(page, async () => {
    const requests = [], approvals = [];
    await page.route('**/api/assistant/actions/**', route => { approvals.push(route.request().url()); return route.fulfill({ json: {} }); });
    await page.route('**/api/assistant/chat/stream', route => {
      requests.push(route.request().postDataJSON());
      return route.fulfill({ contentType: 'text/event-stream', body: requests.length === 1 ? done('A recovery milestone is recommended.', proposal) : done('This creates a recovery point before maintenance.') });
    });
    await send(page, 'Prepare a snapshot proposal.');
    const card = page.locator('.jarvis-msg-assistant .jarvis-action-card');
    await expect(card).toContainText('Recommended Action');
    await expect(card.getByRole('button', { name: 'Approve', exact: true })).toHaveCSS('background-color', 'rgb(0, 240, 255)');
    await card.getByRole('button', { name: 'Explain', exact: true }).click();
    await expect(page.locator('.jarvis-msg-assistant').last()).toContainText('before maintenance');
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests[1])).toContain('without executing it or creating another proposal');
    expect(approvals).toEqual([]);
    await page.reload();
    await expect(page.locator('#jarvis-launcher')).toBeVisible(); await page.locator('#jarvis-launcher').click();
    await expect(page.locator('[data-action-approve="example-snapshot"]')).toBeVisible();
  });
});

for (const action of ['approve', 'reject']) {
  test(`proposal ${action} retains the existing action endpoint and resolved transcript`, async ({ page }) => {
    await withJarvis(page, async () => {
      const writes = [];
      await page.route('**/api/assistant/chat/stream', route => route.fulfill({ contentType: 'text/event-stream', body: done('Review this proposal.', proposal) }));
      await page.route(`**/api/assistant/actions/${proposal.id}/${action}`, route => {
        writes.push({ method: route.request().method(), path: new URL(route.request().url()).pathname });
        return route.fulfill({ json: { status: 'done' } });
      });
      await send(page, 'Prepare a snapshot proposal.');
      await page.locator(`[data-action-${action}="${proposal.id}"]`).click();
      await expect(page.locator('.jarvis-action-resolved')).toContainText(action === 'approve' ? 'Done:' : 'Declined:');
      expect(writes).toEqual([{ method: 'POST', path: `/api/assistant/actions/${proposal.id}/${action}` }]);
    });
  });
}

test('drawer fits a narrow screen and the shared panel still works embedded', async ({ page }) => {
  await withJarvis(page, async () => {
    await page.setViewportSize({ width: 320, height: 640 });
    const layout = await page.locator('#jarvis-panel').evaluate(el => {
      const rect = el.getBoundingClientRect();
      return { width: rect.width, left: rect.left, scroll: el.scrollWidth, client: el.clientWidth };
    });
    expect(layout.width).toBeLessThanOrEqual(320); expect(layout.left).toBeGreaterThanOrEqual(-1);
    expect(layout.scroll).toBeLessThanOrEqual(layout.client + 1);
    await expect(page.locator('#jarvis-input')).toBeInViewport();
    await page.locator('#jarvis-close').click();
    await expect(page.locator('#jarvis-panel')).not.toHaveClass(/open/);
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.locator('.nav-group:has(#nav-jarvis) .nav-group-toggle').click();
    await page.locator('#nav-jarvis').click();
    await expect(page.locator('#jarvis-panel')).toHaveClass(/embedded/);
    await expect(page.locator('#jarvis-form')).toBeVisible();
    await page.locator('#jarvis-close').click();
    await expect(page.locator('#jarvis-panel')).not.toHaveClass(/embedded/);
  });
});
