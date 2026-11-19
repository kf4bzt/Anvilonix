import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeApp, loggedInAgent } from './_agent.js';

test('Control serves a backend page pointing at the Dashboard, no UI files, and the API keeps working', async () => {
  const { app } = await makeApp();
  const page = await request(app).get('/').expect(200).expect('content-type', /text\/html/);
  assert.match(page.text, /Incus Control is running as the Anvilonix backend/);
  assert.match(page.text, /Open the Anvilonix Dashboard/);
  assert.doesNotMatch(page.text, /<script/);
  assert.match((await request(app).get('/index.html').expect(200)).text, /Anvilonix backend/);
  for (const path of ['/app.js', '/styles.css', '/monitoring.html', '/lib/instanceIPv4.js', '/anvilonix-palette.css']) await request(app).get(path).expect(404);
  await request(app).get('/healthz').expect(200);
  const agent = await loggedInAgent(app);
  await agent.get('/api/me').expect(200);
});

test('DASHBOARD_URL becomes an escaped link; an unsafe one is refused', async () => {
  const { app } = await makeApp({ dashboardUrl: 'https://dashboard.example.com/?a="x"' });
  const page = (await request(app).get('/').expect(200)).text;
  assert.match(page, /<a href="https:\/\/dashboard\.example\.com\/\?a=%22x%22">/);
  await assert.rejects(() => makeApp({ dashboardUrl: 'javascript:alert(1)' }), /DASHBOARD_URL must be an http\(s\) URL/);
});

test('an old CONTROL_UI=enabled setting is ignored with a warning, not a failed start', async (t) => {
  const warn = t.mock.method(console, 'warn', () => {});
  const { app } = await makeApp({ controlUi: 'enabled' });
  assert.match((await request(app).get('/').expect(200)).text, /Anvilonix backend/);
  await request(app).get('/app.js').expect(404);
  assert.match(String(warn.mock.calls[0]?.arguments[0]), /CONTROL_UI=enabled is ignored/);
});
