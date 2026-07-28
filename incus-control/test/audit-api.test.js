import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('mutations, forbidden attempts, and failed logins are audited; GETs and bodies are not', async () => {
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }] });
  const admin = await loggedInAgent(app); // admin
  const viewer = await loggedInAgent(app, 'pw', 'val');

  // success: add a server (admin)
  const srv = await admin.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  assert.equal(srv.status, 201);
  // forbidden: viewer tries an instance action -> 403
  const forbidden = await viewer.post(`/api/servers/${srv.body.id}/instances/web/action`).send({ action: 'stop' });
  assert.equal(forbidden.status, 403);
  // failed login (records attempted username, no password)
  const badLogin = await loggedInAgent(app, 'wrong', 'val').catch(() => null);
  assert.equal(badLogin, null);
  // a GET that must NOT be audited
  await admin.get('/api/servers');

  await app.locals.operationalStore.flush(); // ensure fire-and-forget writes landed

  const audit = (await admin.get('/api/operations/audit?limit=500')).body;
  const serialized = JSON.stringify(audit);
  assert.ok(!serialized.includes('"password"') && !serialized.includes('wrong'), 'no password/body captured');

  const addEvent = audit.find((e) => e.action === 'server.add');
  assert.equal(addEvent.outcome, 'success');
  assert.equal(addEvent.username, 'admin');

  const denied = audit.find((e) => e.action === 'instance.action');
  assert.equal(denied.outcome, 'failure');
  assert.equal(denied.status, 403);
  assert.equal(denied.username, 'val');

  const failedLogin = audit.find((e) => e.action === 'auth.login' && e.outcome === 'failure');
  assert.equal(failedLogin.username, 'val');

  assert.ok(!audit.some((e) => e.method === 'GET'), 'GETs are not audited');
});

test('audit outcome filter + admin gate', async () => {
  const { app } = await makeApp({ users: [{ username: 'val', role: 'viewer' }] });
  const admin = await loggedInAgent(app);
  const srv = await admin.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });
  const viewer = await loggedInAgent(app, 'pw', 'val');
  await viewer.post(`/api/servers/${srv.body.id}/instances/web/action`).send({ action: 'stop' }); // 403
  await app.locals.operationalStore.flush();

  const failures = (await admin.get('/api/operations/audit?outcome=failure')).body;
  assert.ok(failures.length >= 1 && failures.every((e) => e.outcome === 'failure'));

  assert.equal((await viewer.get('/api/operations/audit')).status, 403); // non-admin blocked
});

test('logout is audited with the acting user, not anonymous', async () => {
  const { app } = await makeApp();
  const admin = await loggedInAgent(app);
  await admin.post('/logout');
  await app.locals.operationalStore.flush();
  const admin2 = await loggedInAgent(app); // re-login to read audit
  const audit = (await admin2.get('/api/operations/audit?type=auth')).body;
  const logout = audit.find((e) => e.action === 'auth.logout');
  assert.ok(logout, 'logout event recorded');
  assert.equal(logout.username, 'admin');
  assert.equal(logout.role, 'admin');
});
