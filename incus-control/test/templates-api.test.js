import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('operator can create/list/update/delete templates; viewer forbidden; validation enforced', async () => {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }, { username: 'val', role: 'viewer' }] });
  const op = await loggedInAgent(app, 'pw', 'op');
  const val = await loggedInAgent(app, 'pw', 'val');

  assert.equal((await val.get('/api/templates')).status, 403);
  assert.equal((await op.get('/api/templates')).status, 200);
  assert.deepEqual((await op.get('/api/templates')).body, []);

  const bad = await op.post('/api/templates').send({ spec: { image: 'debian/12' } }); // missing name
  assert.equal(bad.status, 400);
  const bad2 = await op.post('/api/templates').send({ name: 'x', spec: 'not-an-object' });
  assert.equal(bad2.status, 400);

  const created = await op.post('/api/templates').send({ name: 'standard-web', spec: { type: 'container', image: 'debian/12', profiles: ['default'] } });
  assert.equal(created.status, 201);
  assert.ok(created.body.id);
  assert.equal(created.body.name, 'standard-web');

  assert.equal((await val.post('/api/templates').send({ name: 'x', spec: {} })).status, 403);

  const updated = await op.put(`/api/templates/${created.body.id}`).send({ name: 'renamed' });
  assert.equal(updated.status, 200);
  assert.equal(updated.body.name, 'renamed');

  const missing = await op.put('/api/templates/does-not-exist').send({ name: 'x' });
  assert.equal(missing.status, 404);

  assert.equal((await val.put(`/api/templates/${created.body.id}`).send({ name: 'viewer-should-not' })).status, 403);
  assert.equal((await val.delete(`/api/templates/${created.body.id}`)).status, 403);
  const stillThere = (await op.get('/api/templates')).body.find((t) => t.id === created.body.id);
  assert.ok(stillThere, 'viewer-forbidden PUT/DELETE must not have mutated the template');
  assert.equal(stillThere.name, 'renamed');

  assert.equal((await op.delete(`/api/templates/${created.body.id}`)).status, 200);
  assert.equal((await op.delete(`/api/templates/${created.body.id}`)).status, 404);
});
