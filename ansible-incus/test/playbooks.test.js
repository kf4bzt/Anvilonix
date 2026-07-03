import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { makeApp, loggedInAgent } from './_agent.js';

async function folder() {
  const dir = await mkdtemp(join(tmpdir(), 'pb-'));
  return { id: 'f1', label: 'Test', path: dir };
}

test('create, list, get, update, delete a playbook', async () => {
  const f = await folder();
  const { app } = await makeApp({ folders: [f] });
  const agent = await loggedInAgent(app);
  const yaml = '---\n- name: demo\n  hosts: all\n  tasks: []\n';

  const created = await agent.post('/api/playbooks?folderId=f1').send({ name: 'demo.yml', content: yaml });
  assert.equal(created.status, 201);

  const list = await agent.get('/api/playbooks?folderId=f1');
  assert.deepEqual(list.body, [{ name: 'demo.yml' }]);

  const got = await agent.get('/api/playbooks/demo.yml?folderId=f1');
  assert.equal(got.body.content, yaml);

  const upd = await agent.put('/api/playbooks/demo.yml?folderId=f1').send({ content: yaml + '# edit\n' });
  assert.equal(upd.status, 200);

  const del = await agent.delete('/api/playbooks/demo.yml?folderId=f1');
  assert.equal(del.status, 200);
  const list2 = await agent.get('/api/playbooks?folderId=f1');
  assert.deepEqual(list2.body, []);
});

test('rejects invalid YAML', async () => {
  const f = await folder();
  const { app } = await makeApp({ folders: [f] });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/playbooks?folderId=f1').send({ name: 'bad.yml', content: 'a: b:\n  - [' });
  assert.equal(res.status, 400);
});

test('rejects path traversal in name', async () => {
  const f = await folder();
  const { app } = await makeApp({ folders: [f] });
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/playbooks?folderId=f1').send({ name: '../evil.yml', content: '---\n[]\n' });
  assert.equal(res.status, 400);
});

test('rejects unknown folderId', async () => {
  const f = await folder();
  const { app } = await makeApp({ folders: [f] });
  const agent = await loggedInAgent(app);
  const res = await agent.get('/api/playbooks?folderId=nope');
  assert.equal(res.status, 400);
});
