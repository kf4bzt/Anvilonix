import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('operator gets a console ticket bound to the instance; viewer 403; unknown server 404', async () => {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }, { username: 'val', role: 'viewer' }] });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });

  const op = await loggedInAgent(app, 'pw', 'op');
  const r = await op.post(`/api/servers/${srv.body.id}/instances/web/console`);
  assert.equal(r.status, 200);
  assert.ok(r.body.ticket);
  assert.deepEqual(app.locals.consoleTickets.consume(r.body.ticket), { serverId: srv.body.id, name: 'web' });

  const val = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await val.post(`/api/servers/${srv.body.id}/instances/web/console`)).status, 403);
  assert.equal((await op.post(`/api/servers/nope/instances/web/console`)).status, 404);
});

test('operator gets a logs-follow ticket bound to the instance; viewer 403; unknown server 404', async () => {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }, { username: 'val', role: 'viewer' }] });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'aa' });

  const op = await loggedInAgent(app, 'pw', 'op');
  const r = await op.post(`/api/servers/${srv.body.id}/instances/web/logs/follow`);
  assert.equal(r.status, 200);
  assert.ok(r.body.ticket);
  assert.deepEqual(app.locals.consoleTickets.consume(r.body.ticket), { serverId: srv.body.id, name: 'web' });

  const val = await loggedInAgent(app, 'pw', 'val');
  assert.equal((await val.post(`/api/servers/${srv.body.id}/instances/web/logs/follow`)).status, 403);
  assert.equal((await op.post(`/api/servers/nope/instances/web/logs/follow`)).status, 404);
});
