import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

test('admin creates, lists, and validates users; passwordHash never leaks', async () => {
  const { app } = await makeApp();
  const ad = await loggedInAgent(app);

  // create
  const created = await ad.post('/api/users').send({ username: 'lab1', password: 'secret1', role: 'operator' });
  assert.equal(created.status, 201);
  assert.equal(created.body.role, 'operator');
  assert.equal(created.body.username, 'lab1');
  assert.equal('passwordHash' in created.body, false);

  // list includes admin + lab1, no hashes
  const list = await ad.get('/api/users');
  assert.equal(list.status, 200);
  assert.ok(list.body.some((u) => u.username === 'lab1' && u.role === 'operator'));
  assert.ok(list.body.every((u) => !('passwordHash' in u)));

  // validation
  assert.equal((await ad.post('/api/users').send({ username: 'lab1', password: 'x', role: 'viewer' })).status, 409); // dup
  assert.equal((await ad.post('/api/users').send({ username: 'x', password: 'x', role: 'nope' })).status, 400); // bad role
  assert.equal((await ad.post('/api/users').send({ username: 'x', role: 'viewer' })).status, 400); // no password
  assert.equal((await ad.post('/api/users').send({ username: 'bad name', password: 'x', role: 'viewer' })).status, 400); // bad username
});

test('admin changes role and resets password; new password works to log in', async () => {
  const { app } = await makeApp({ users: [{ username: 'u1', role: 'viewer' }] });
  const ad = await loggedInAgent(app);
  const u1 = (await ad.get('/api/users')).body.find((u) => u.username === 'u1');

  // change role viewer -> operator
  assert.equal((await ad.put(`/api/users/${u1.id}`).send({ role: 'operator' })).status, 200);
  assert.equal((await ad.get('/api/users')).body.find((u) => u.id === u1.id).role, 'operator');

  // reset password, then log in with the new one
  assert.equal((await ad.put(`/api/users/${u1.id}`).send({ password: 'brandnew' })).status, 200);
  const relog = await loggedInAgent(app, 'brandnew', 'u1');
  assert.equal((await relog.get('/api/me')).body.username, 'u1');
});

test('guards: last admin cannot be demoted or deleted; cannot delete yourself', async () => {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }] });
  const ad = await loggedInAgent(app);
  const adminUser = (await ad.get('/api/users')).body.find((u) => u.username === 'admin');

  assert.equal((await ad.put(`/api/users/${adminUser.id}`).send({ role: 'operator' })).status, 400); // demote last admin
  assert.equal((await ad.delete(`/api/users/${adminUser.id}`)).status, 400); // delete self (is last admin) -> 400

  // delete a normal user works
  const op = (await ad.get('/api/users')).body.find((u) => u.username === 'op');
  assert.equal((await ad.delete(`/api/users/${op.id}`)).status, 200);
  assert.equal((await ad.get('/api/users')).body.some((u) => u.username === 'op'), false);
});

test('non-admins are forbidden from all /api/users routes', async () => {
  const { app } = await makeApp({ users: [{ username: 'op', role: 'operator' }, { username: 'val', role: 'viewer' }] });
  for (const u of ['op', 'val']) {
    const ag = await loggedInAgent(app, 'pw', u);
    assert.equal((await ag.get('/api/users')).status, 403);
    assert.equal((await ag.post('/api/users').send({ username: 'z', password: 'z', role: 'viewer' })).status, 403);
    assert.equal((await ag.put('/api/users/anything').send({ role: 'admin' })).status, 403);
    assert.equal((await ag.delete('/api/users/anything')).status, 403);
  }
});
