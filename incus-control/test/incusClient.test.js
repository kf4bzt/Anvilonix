import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIncusClient } from '../lib/incusClient.js';

// A scripted transport: maps `${method} ${path}` to a canned { statusCode, json }.
function fakeTransport(routes) {
  const calls = [];
  const request = async ({ method, path, body }) => {
    calls.push({ method, path, body });
    const key = `${method} ${path}`;
    if (!(key in routes)) throw new Error(`unexpected call ${key}`);
    return routes[key];
  };
  return { request, calls };
}

test('sync response returns metadata', async () => {
  const { request } = fakeTransport({
    'GET /1.0/instances?recursion=2': { statusCode: 200, json: { type: 'sync', metadata: [{ name: 'web' }] } },
  });
  const client = createIncusClient({ request });
  assert.deepEqual(await client.listInstances(), [{ name: 'web' }]);
});

test('async action awaits the operation', async () => {
  const { request, calls } = fakeTransport({
    'PUT /1.0/instances/web/state': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/op1' } },
    'GET /1.0/operations/op1/wait': { statusCode: 200, json: { type: 'sync', metadata: { status_code: 200, status: 'Success' } } },
  });
  const client = createIncusClient({ request });
  const op = await client.instanceAction('web', 'start');
  assert.equal(op.status, 'Success');
  assert.deepEqual(calls[0].body, { action: 'start', timeout: 30, force: false });
});

test('renameInstance posts the new name and awaits the operation', async () => {
  const { request, calls } = fakeTransport({
    'POST /1.0/instances/web': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/o1' } },
    'GET /1.0/operations/o1/wait': { statusCode: 200, json: { type: 'sync', metadata: { status_code: 200 } } },
  });
  await createIncusClient({ request }).renameInstance('web', 'web-old');
  assert.deepEqual(calls[0], { method: 'POST', path: '/1.0/instances/web', body: { name: 'web-old' } });
  assert.equal(calls[1].path, '/1.0/operations/o1/wait');
});

test('listOperations and getSnapshot are plain reads with encoded names', async () => {
  const { request, calls } = fakeTransport({
    'GET /1.0/operations?recursion=1': { statusCode: 200, json: { type: 'sync', metadata: { running: [] } } },
    'GET /1.0/instances/a%2Fb/snapshots/s%2F1': { statusCode: 200, json: { type: 'sync', metadata: { name: 's/1' } } },
  });
  const c = createIncusClient({ request });
  assert.deepEqual(await c.listOperations(), { running: [] });
  assert.deepEqual(await c.getSnapshot('a/b', 's/1'), { name: 's/1' });
  assert.ok(calls.every((x) => x.method === 'GET' && x.body === undefined));
});

test('error envelope rejects with statusCode', async () => {
  const { request } = fakeTransport({
    'GET /1.0/instances/ghost': { statusCode: 404, json: { type: 'error', error: 'not found', error_code: 404 } },
  });
  const client = createIncusClient({ request });
  await assert.rejects(() => client.getInstance('ghost'), (e) => e.statusCode === 404);
});

test('failed operation rejects', async () => {
  const { request } = fakeTransport({
    'DELETE /1.0/instances/web': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/op2' } },
    'GET /1.0/operations/op2/wait': { statusCode: 200, json: { type: 'sync', metadata: { status_code: 400, err: 'instance is running' } } },
  });
  const client = createIncusClient({ request });
  await assert.rejects(() => client.deleteInstance('web'), /instance is running/);
});

test('listImages requests local images with recursion', async () => {
  const { request } = fakeTransport({
    'GET /1.0/images?recursion=1': { statusCode: 200, json: { type: 'sync', metadata: [{ fingerprint: 'abc', type: 'container' }] } },
  });
  const client = createIncusClient({ request });
  const imgs = await client.listImages();
  assert.equal(imgs[0].fingerprint, 'abc');
});

test('snapshot + patch methods hit the right method/path/body', async () => {
  const { request, calls } = fakeTransport({
    'GET /1.0/instances/web/snapshots?recursion=1': { statusCode: 200, json: { type: 'sync', metadata: [{ name: 'snap0' }] } },
    'POST /1.0/instances/web/snapshots': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/o1' } },
    'GET /1.0/operations/o1/wait': { statusCode: 200, json: { type: 'sync', metadata: { status: 'Success' } } },
    'PUT /1.0/instances/web': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/o2' } },
    'GET /1.0/operations/o2/wait': { statusCode: 200, json: { type: 'sync', metadata: { status: 'Success' } } },
    'PATCH /1.0/instances/web': { statusCode: 200, json: { type: 'sync', metadata: {} } },
    'DELETE /1.0/instances/web/snapshots/snap0': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/o3' } },
    'GET /1.0/operations/o3/wait': { statusCode: 200, json: { type: 'sync', metadata: { status: 'Success' } } },
  });
  const c = createIncusClient({ request });
  assert.equal((await c.listSnapshots('web'))[0].name, 'snap0');
  await c.createSnapshot('web', 'snap0', false);
  assert.deepEqual(calls.find((x) => x.method === 'POST' && x.path === '/1.0/instances/web/snapshots').body, { name: 'snap0', stateful: false });
  await c.restoreSnapshot('web', 'snap0');
  assert.deepEqual(calls.find((x) => x.method === 'PUT' && x.path === '/1.0/instances/web').body, { restore: 'snap0' });
  await c.patchInstance('web', { config: { 'snapshots.schedule': '@daily' } });
  assert.deepEqual(calls.find((x) => x.method === 'PATCH').body, { config: { 'snapshots.schedule': '@daily' } });
  await c.deleteSnapshot('web', 'snap0');
});

test('health/resource methods hit the right paths', async () => {
  const { request } = fakeTransport({
    'GET /1.0/resources': { statusCode: 200, json: { type: 'sync', metadata: { cpu: { total: 12 } } } },
    'GET /1.0/resources?target=node-a': { statusCode: 200, json: { type: 'sync', metadata: { cpu: { total: 8, sockets: [{ vendor: 'AuthenticAMD', name: 'AMD Ryzen 5 3600' }] } } } },
    'GET /1.0/networks?recursion=1': { statusCode: 200, json: { type: 'sync', metadata: [{ name: 'br0' }] } },
    'GET /1.0/storage-pools?recursion=1': { statusCode: 200, json: { type: 'sync', metadata: [{ name: 'default', driver: 'btrfs' }] } },
    'GET /1.0/storage-pools/default/resources': { statusCode: 200, json: { type: 'sync', metadata: { space: { used: 1, total: 2 } } } },
    'GET /1.0/storage-pools/default/resources?target=node-a': { statusCode: 200, json: { type: 'sync', metadata: { space: { used: 3, total: 4 } } } },
    'GET /1.0/profiles?recursion=1': { statusCode: 200, json: { type: 'sync', metadata: [{ name: 'default' }] } },
  });
  const c = createIncusClient({ request });
  assert.equal((await c.getResources()).cpu.total, 12);
  assert.equal((await c.getResources('node-a')).cpu.sockets[0].name, 'AMD Ryzen 5 3600');
  assert.equal((await c.listNetworks())[0].name, 'br0');
  assert.equal((await c.listStoragePools())[0].driver, 'btrfs');
  assert.equal((await c.storagePoolResources('default')).space.used, 1);
  assert.equal((await c.storagePoolResources('default', 'node-a')).space.used, 3);
  assert.equal((await c.listProfiles())[0].name, 'default');
});

test('resource CRUD methods hit the right method/path/body', async () => {
  const { request, calls } = fakeTransport({
    'POST /1.0/profiles': { statusCode: 201, json: { type: 'sync', metadata: {} } },
    'GET /1.0/networks/br0': { statusCode: 200, json: { type: 'sync', metadata: { name: 'br0' } } },
    'PUT /1.0/storage-pools/default': { statusCode: 200, json: { type: 'sync', metadata: {} } },
    'DELETE /1.0/profiles/p1': { statusCode: 200, json: { type: 'sync', metadata: {} } },
  });
  const c = createIncusClient({ request });
  await c.createProfile({ name: 'p1', config: {} });
  assert.deepEqual(calls.find((x) => x.method === 'POST' && x.path === '/1.0/profiles').body, { name: 'p1', config: {} });
  assert.equal((await c.getNetwork('br0')).name, 'br0');
  await c.updateStoragePool('default', { description: 'x' });
  assert.deepEqual(calls.find((x) => x.method === 'PUT').body, { description: 'x' });
  await c.deleteProfile('p1');
  assert.ok(calls.find((x) => x.method === 'DELETE' && x.path === '/1.0/profiles/p1'));
});

test('getStoragePool/updateStoragePool target a specific cluster member — needed since a member\'s own size/source can differ from the pool\'s shared/merged view', async () => {
  const { request } = fakeTransport({
    'GET /1.0/storage-pools/default': { statusCode: 200, json: { type: 'sync', metadata: { config: {} } } },
    'GET /1.0/storage-pools/default?target=node-a': { statusCode: 200, json: { type: 'sync', metadata: { config: { size: '30GiB' } } } },
    'PUT /1.0/storage-pools/default?target=node-a': { statusCode: 200, json: { type: 'sync', metadata: {} } },
  });
  const c = createIncusClient({ request });
  assert.equal((await c.getStoragePool('default')).config.size, undefined);
  assert.equal((await c.getStoragePool('default', 'node-a')).config.size, '30GiB');
  await c.updateStoragePool('default', { config: { size: '50GiB' } }, 'node-a');
});

test('getConsoleLog returns the raw response body', async () => {
  const { request } = fakeTransport({
    'GET /1.0/instances/web/console': { statusCode: 200, json: {}, raw: 'boot line\r\nready' },
  });
  const client = createIncusClient({ request });
  assert.equal(await client.getConsoleLog('web'), 'boot line\r\nready');
});

test('listLogs returns the log-file path list', async () => {
  const { request } = fakeTransport({
    'GET /1.0/instances/web/logs': { statusCode: 200, json: { type: 'sync', metadata: ['/1.0/instances/web/logs/lxc.log'] } },
  });
  const client = createIncusClient({ request });
  assert.deepEqual(await client.listLogs('web'), ['/1.0/instances/web/logs/lxc.log']);
});

test('getLogFile returns raw file content', async () => {
  const { request, calls } = fakeTransport({
    'GET /1.0/instances/web/logs/lxc.log': { statusCode: 200, json: {}, raw: 'lxc log content' },
  });
  const client = createIncusClient({ request });
  assert.equal(await client.getLogFile('web', 'lxc.log'), 'lxc log content');
  assert.equal(calls[0].path, '/1.0/instances/web/logs/lxc.log');
});

test('a raw request surfaces an Incus error envelope', async () => {
  const { request } = fakeTransport({
    'GET /1.0/instances/web/console': { statusCode: 404, json: { type: 'error', error: 'not found', error_code: 404 } },
  });
  const client = createIncusClient({ request });
  await assert.rejects(() => client.getConsoleLog('web'), /not found/);
});

test('serverInfo(target) queries a specific cluster member', async () => {
  const { request, calls } = fakeTransport({
    'GET /1.0?target=node2': { statusCode: 200, json: { type: 'sync', metadata: { environment: { server_version: '6.3' } } } },
  });
  const client = createIncusClient({ request });
  const info = await client.serverInfo('node2');
  assert.equal(info.environment.server_version, '6.3');
  assert.equal(calls[0].path, '/1.0?target=node2');
});

test('serverInfo() with no target is unchanged', async () => {
  const { request, calls } = fakeTransport({
    'GET /1.0': { statusCode: 200, json: { type: 'sync', metadata: { environment: { server_version: '6.3' } } } },
  });
  const client = createIncusClient({ request });
  await client.serverInfo();
  assert.equal(calls[0].path, '/1.0');
});

test('execNonInteractive posts a non-interactive exec, waits, and fetches the operation-provided output path directly', async () => {
  const { request, calls } = fakeTransport({
    'POST /1.0/instances/web/exec': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/op1' } },
    'GET /1.0/operations/op1/wait?timeout=30': { statusCode: 200, json: { type: 'sync', metadata: { status_code: 200, status: 'Success', metadata: { output: { '1': '/1.0/instances/web/logs/exec-output/exec_op1.stdout', '2': '/1.0/instances/web/logs/exec-output/exec_op1.stderr' }, return: 0 } } } },
    'GET /1.0/instances/web/logs/exec-output/exec_op1.stdout': { statusCode: 200, json: {}, raw: '3\n' },
  });
  const client = createIncusClient({ request });
  const result = await client.execNonInteractive('web', ['sh', '-c', 'echo 3']);
  assert.deepEqual(result, { returnCode: 0, stdout: '3\n' });
  // the output path must be fetched EXACTLY as given by the operation, not re-derived/re-encoded
  assert.equal(calls[2].path, '/1.0/instances/web/logs/exec-output/exec_op1.stdout');
});

test('execNonInteractive returns empty stdout (not a throw) when the operation reports no output path', async () => {
  const { request } = fakeTransport({
    'POST /1.0/instances/web/exec': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/op2' } },
    'GET /1.0/operations/op2/wait?timeout=30': { statusCode: 200, json: { type: 'sync', metadata: { status_code: 200, status: 'Success', metadata: { return: 0 } } } },
  });
  const client = createIncusClient({ request });
  const result = await client.execNonInteractive('web', ['true']);
  assert.deepEqual(result, { returnCode: 0, stdout: '' });
});

test('execNonInteractive surfaces a sync error envelope the same way other client calls do', async () => {
  const { request } = fakeTransport({
    'POST /1.0/instances/web/exec': { statusCode: 404, json: { type: 'error', error: 'not found', error_code: 404 } },
  });
  const client = createIncusClient({ request });
  await assert.rejects(() => client.execNonInteractive('web', ['true']), (e) => e.statusCode === 404 && e.expose === true);
});

test('execNonInteractive bounds the /wait call with a timeout so a hung guest command cannot block forever', async () => {
  const { request, calls } = fakeTransport({
    'POST /1.0/instances/web/exec': { statusCode: 202, json: { type: 'async', operation: '/1.0/operations/op3' } },
    'GET /1.0/operations/op3/wait?timeout=30': { statusCode: 200, json: { type: 'sync', metadata: { status_code: 200, status: 'Success', metadata: { return: 0 } } } },
  });
  const client = createIncusClient({ request });
  const result = await client.execNonInteractive('web', ['true']);
  assert.deepEqual(result, { returnCode: 0, stdout: '' });
  assert.ok(calls.some((c) => c.path === '/1.0/operations/op3/wait?timeout=30'));
});


test('forward discovery requests objects instead of URL strings', async () => {
  const { request } = fakeTransport({
    'GET /1.0/networks/br0/forwards?recursion=1': {
      statusCode: 200, json: { type: 'sync', metadata: [{ listen_address: '192.0.2.1', ports: [] }] },
    },
  });
  const client = createIncusClient({ request });
  assert.equal((await client.listNetworkForwards('br0'))[0].listen_address, '192.0.2.1');
});

test('snapshot expiry uses the returned ETag and sends only expiry with If-Match',async()=>{
  const calls=[];const client=createIncusClient({request:async options=>{calls.push(options);return options.method==='GET'?{statusCode:200,json:{type:'sync',metadata:{name:'web/snap0'}},headers:{etag:'"snapshot-version"'}}:{statusCode:200,json:{type:'sync',metadata:{}}};}});
  const r=await client.getSnapshotWithEtag('web','snap0');assert.equal(r.etag,'"snapshot-version"');
  await client.updateSnapshotExpiry('web','snap0',null,r.etag);
  assert.equal(calls[1].path,'/1.0/instances/web/snapshots/snap0');assert.equal(calls[1].ifMatch,r.etag);assert.deepEqual(calls[1].body,{expires_at:'0001-01-01T00:00:00Z'});
  assert.throws(()=>client.updateSnapshotExpiry('web','snap0',null,''),/ETag/);
});
test('reviewed checkpoint restore explicitly disables memory-state restoration',async()=>{
 const {request,calls}=fakeTransport({'PUT /1.0/instances/web':{statusCode:200,json:{type:'sync',metadata:{ok:true}}}});
 await createIncusClient({request}).restoreCheckpoint('web','snap0');assert.deepEqual(calls,[{method:'PUT',path:'/1.0/instances/web',body:{restore:'snap0',stateful:false}}]);
});
