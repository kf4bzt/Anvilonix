import { test } from 'node:test';
import assert from 'node:assert/strict';
import request from 'supertest';
import { makeApp, loggedInAgent } from './_agent.js';

test('by default Control serves a backend page instead of its UI, and the API keeps working', async () => {
  // An empty CONTROL_UI is the default: disabled.
  const { app } = await makeApp({ controlUi: '' });
  const page = await request(app).get('/').expect(200).expect('content-type', /text\/html/);
  assert.match(page.text, /Incus Control is running as the Anvilonix backend/);
  assert.match(page.text, /Open the Anvilonix Dashboard/);
  assert.doesNotMatch(page.text, /<script/);
  assert.match((await request(app).get('/index.html').expect(200)).text, /Anvilonix backend/);
  await request(app).get('/app.js').expect(404);
  await request(app).get('/monitoring.html').expect(404);
  await request(app).get('/lib/instanceIPv4.js').expect(404);
  await request(app).get('/healthz').expect(200);
  const agent = await loggedInAgent(app);
  await agent.get('/api/me').expect(200);
});

test('DASHBOARD_URL becomes an escaped link; bad settings are refused', async () => {
  const { app } = await makeApp({ controlUi: 'disabled', dashboardUrl: 'https://dashboard.example.com/?a="x"' });
  const page = (await request(app).get('/').expect(200)).text;
  assert.match(page, /<a href="https:\/\/dashboard\.example\.com\/\?a=%22x%22">/);
  await assert.rejects(() => makeApp({ controlUi: 'on' }), /CONTROL_UI must be "disabled" or "enabled"/);
  await assert.rejects(() => makeApp({ controlUi: 'disabled', dashboardUrl: 'javascript:alert(1)' }), /DASHBOARD_URL must be an http\(s\) URL/);
});

test('CONTROL_UI=enabled still serves the UI, including lib/ modules', async () => {
  const { app } = await makeApp({ controlUi: 'enabled' });
  assert.match((await request(app).get('/').expect(200)).text, /id="add-server"/);
  await request(app).get('/app.js').expect(200);
  await request(app).get('/lib/instanceIPv4.js').expect(200).expect('cache-control', /no-cache/);
});
