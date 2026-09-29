import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeApp, loggedInAgent } from './_agent.js';

function fakeFactory() {
  const client = { listInstances: async () => [], getInstance: async (n) => ({ name: n, status: 'Running' }) };
  return async () => client;
}

async function seededApp({ users, anvilonixUrl = 'http://anv.local', anvilonixTriggerToken = 'trigger-tok', ...opts } = {}) {
  const { app } = await makeApp({ users, clientFactory: fakeFactory(), anvilonixUrl, anvilonixTriggerToken, ...opts });
  const ad = await loggedInAgent(app);
  const srv = await ad.post('/api/servers').send({ name: 'p', apiUrl: 'https://x:8443', fingerprint: 'AA' });
  return { app, serverId: srv.body.id };
}

test('anvilonix-backup route is 501 when anvilonixUrl/anvilonixTriggerToken are not configured at all', async () => {
  const { app, serverId } = await seededApp({ anvilonixUrl: '', anvilonixTriggerToken: '' });
  const op = await loggedInAgent(app);
  const res = await op.post(`/api/servers/${serverId}/instances/web/anvilonix-backup`);
  assert.equal(res.status, 501);
});

test('anvilonix-backup route is 404 when no matching Anvilonix source is registered for this server', async () => {
  const { app, serverId } = await seededApp({
    fetchAnvilonixStatus: async () => ({ sources: [{ id: 'other', type: 'incus', apiUrl: 'https://different:8443', fingerprint: 'ZZ' }] }),
    triggerAnvilonixBackup: async () => ({ ok: true }),
  });
  const op = await loggedInAgent(app);
  const res = await op.post(`/api/servers/${serverId}/instances/web/anvilonix-backup`);
  assert.equal(res.status, 404);
});

test('anvilonix-backup route matches the source by apiUrl+fingerprint and calls triggerAnvilonixBackup with its id', async () => {
  const calls = [];
  const { app, serverId } = await seededApp({
    fetchAnvilonixStatus: async () => ({ sources: [{ id: 'anv-src-1', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA' }] }),
    triggerAnvilonixBackup: async (args) => { calls.push(args); return { ok: true, name: 'backup-x', bytes: 123, remoteStatus: 'success' }; },
  });
  const op = await loggedInAgent(app);
  const res = await op.post(`/api/servers/${serverId}/instances/web/anvilonix-backup`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { ok: true, name: 'backup-x', bytes: 123, remoteStatus: 'success' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].sourceId, 'anv-src-1');
  assert.equal(calls[0].instance, 'web');
});

test('anvilonix-backup route surfaces a triggerAnvilonixBackup failure with its status code', async () => {
  const { app, serverId } = await seededApp({
    fetchAnvilonixStatus: async () => ({ sources: [{ id: 'anv-src-1', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA' }] }),
    triggerAnvilonixBackup: async () => { const e = new Error('incus unreachable'); e.statusCode = 500; throw e; },
  });
  const op = await loggedInAgent(app);
  const res = await op.post(`/api/servers/${serverId}/instances/web/anvilonix-backup`);
  assert.equal(res.status, 500);
  assert.match(res.body.error, /incus unreachable/);
});

test('anvilonix-backup route requires operator role, same as other instance actions', async () => {
  const { app, serverId } = await seededApp({
    users: [{ username: 'val', role: 'viewer' }],
    fetchAnvilonixStatus: async () => ({ sources: [{ id: 'anv-src-1', type: 'incus', apiUrl: 'https://x:8443', fingerprint: 'AA' }] }),
    triggerAnvilonixBackup: async () => ({ ok: true }),
  });
  const viewer = await loggedInAgent(app, 'pw', 'val');
  const res = await viewer.post(`/api/servers/${serverId}/instances/web/anvilonix-backup`);
  assert.equal(res.status, 403);
});

test('anvilonix-backup route 404s for an unknown server before touching Anvilonix at all', async () => {
  const { app } = await seededApp({
    fetchAnvilonixStatus: async () => { throw new Error('must not be called'); },
    triggerAnvilonixBackup: async () => { throw new Error('must not be called'); },
  });
  const op = await loggedInAgent(app);
  const res = await op.post('/api/servers/does-not-exist/instances/web/anvilonix-backup');
  assert.equal(res.status, 404);
});

test('destination chooser lists configured targets, validates selection and fails closed with an older service', async () => {
  const calls=[];
  const status={sources:[{id:'source',type:'incus',apiUrl:'https://x:8443',fingerprint:'AA'}],capabilities:{backupDestinationSelection:true},backupDestinations:{local:'/app/storage',targets:[{id:'vault',name:'Vault',type:'s3'}]},schedules:[{sourceId:'source',instance:'web',schedule:{targetId:'vault'}}]};
  const {app,serverId}=await seededApp({fetchAnvilonixStatus:async()=>status,triggerAnvilonixBackup:async args=>{calls.push(args);return {ok:true,status:'running'};}});
  const op=await loggedInAgent(app);
  const path=`/api/servers/${serverId}/instances/web/anvilonix-backup`;
  const options=await op.get(path);assert.equal(options.status,200);assert.equal(options.body.policyTargetId,'vault');
  assert.equal((await op.post(path).send({destination:{mode:'target',targetId:'missing'}})).status,400);assert.equal(calls.length,0);
  assert.equal((await op.post(path).send({destination:{mode:'local'}})).status,200);assert.deepEqual(calls[0].destination,{mode:'local'});
  assert.equal((await op.post(path).send({destination:{mode:'target',targetId:'vault'}})).status,200);assert.deepEqual(calls[1].destination,{mode:'target',targetId:'vault'});
  status.capabilities={};
  assert.equal((await op.get(path)).status,409);
  assert.equal((await op.post(path).send({destination:{mode:'local'}})).status,409);assert.equal(calls.length,2);
});
