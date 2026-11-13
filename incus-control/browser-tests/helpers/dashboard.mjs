import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { once } from 'node:events';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { X509Certificate, randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { makeApp, loggedInAgent } from '../../test/_agent.js';
import { attachConsole } from '../../lib/consoleWs.js';
import { createHttpsTransport } from '../../lib/incusTransport.js';
import { createIncusClient } from '../../lib/incusClient.js';

async function listen(server) {
  server.listen(0, '127.0.0.1'); await once(server, 'listening'); return server.address().port;
}

// Synthetic infrastructure only. The browser runs the unmodified production
// HTML and app entry point through a real HTTP/WebSocket reverse proxy.
export async function startDashboard(scenario = 'healthy') {
  const tlsDir = await mkdtemp(join(tmpdir(), 'doctor-browser-tls-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-keyout', join(tlsDir, 'key'), '-out', join(tlsDir, 'cert')], { stdio: 'ignore' });
  const cert = await readFile(join(tlsDir, 'cert')), key = await readFile(join(tlsDir, 'key'));
  const fingerprint = new X509Certificate(cert).fingerprint256;
  const operations = new Map();
  let inputFrames = 0, cancelledOperations = 0, placement = 'member-a';
  const instanceActions = [], memberActions = [], snapshots = [], instanceStates = new Map();
  const incusWs = new WebSocketServer({ noServer: true });
  const incus = https.createServer({ cert, key, ca: cert, requestCert: true, rejectUnauthorized: true }, async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET' && req.url === '/1.0') {
      res.end(JSON.stringify({ type: 'sync', metadata: { auth: 'trusted', environment: { server_version: 'fixture' } } })); return;
    }
    if (req.method === 'GET' && req.url.startsWith('/1.0/instances/')) {
      res.end(JSON.stringify({ type: 'sync', metadata: { name: decodeURIComponent(req.url.split('/').at(-1)), type: 'virtual-machine', status: 'Running', config: { 'image.os': 'ubuntu' } } })); return;
    }
    if (req.method === 'DELETE') {
      const op = operations.get(req.url.split('/').at(-1));
      if (op) { cancelledOperations++; for (const ws of Object.values(op.sockets)) ws.close(); }
      res.end(JSON.stringify({ type: 'sync', metadata: {} })); return;
    }
    if (req.method !== 'POST' || !/\/(exec|console)$/.test(req.url)) { res.statusCode = 404; res.end('{}'); return; }
    let raw = ''; for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    if (scenario === 'console-failure') {
      res.statusCode = 502; res.end(JSON.stringify({ type: 'error', error: 'Synthetic console unavailable' })); return;
    }
    const id = randomUUID();
    const nonce = body.command?.join(' ').match(/doctor-pong:([a-f0-9]{32})/)?.[1];
    operations.set(id, { nonce, sockets: {}, serial: body.type === 'console', rows: 24, cols: 80 });
    res.statusCode = 202;
    res.end(JSON.stringify({ type: 'async', operation: `/1.0/operations/${id}`,
      metadata: { metadata: { fds: { 0: 'data', control: 'control' } } } }));
  });
  incus.on('upgrade', (req, socket, head) => {
    const url = new URL(req.url, 'https://localhost');
    const id = url.pathname.split('/')[3];
    const op = operations.get(id);
    if (!op) { socket.destroy(); return; }
    const role = url.searchParams.get('secret');
    incusWs.handleUpgrade(req, socket, head, ws => {
      op.sockets[role] = ws;
      ws.on('error', () => {});
      ws.on('message', data => {
        if (role === 'control') {
          const message = JSON.parse(data.toString());
          if (message.command === 'window-resize') { op.rows = Number(message.args.height); op.cols = Number(message.args.width); }
        } else {
          inputFrames++;
          if (scenario !== 'hang' && op.nonce && data.toString().trim() === `doctor-ping:${op.nonce}`) ws.send(Buffer.from(`doctor-pong:${op.nonce}:${op.rows} ${op.cols}\r\n`));
        }
      });
      if (role === 'data' && !op.nonce && !op.serial) ws.send(Buffer.from('Synthetic guest shell\r\n'));
    });
  });
  const incusPort = await listen(incus);
  const vm = { name: 'test-vm', type: 'virtual-machine', status: 'Running', config: { 'image.os': 'ubuntu' }, state: {} };
  const pinnedClient = createIncusClient({ request: createHttpsTransport({
    apiUrl: `https://127.0.0.1:${incusPort}`, fingerprint: scenario === 'certificate' ? '00'.repeat(32) : fingerprint,
    clientCert: cert, clientKey: key,
  }) });
  const client = {
    serverInfo: pinnedClient.serverInfo,
    listInstances: async () => scenario.startsWith('topology') ? [
      { ...vm, status: instanceStates.get(vm.name) || vm.status, location: placement, expanded_devices: { root: { type: 'disk', pool: 'shared', path: '/' }, eth0: { type: 'nic', network: 'br0' } }, state: { network: { eth0: { addresses: [{ address: '10.20.0.2', scope: 'global' }] } } } },
      { ...vm, name: 'other-vm', location: 'member-b', expanded_devices: { root: { type: 'disk', pool: 'shared', path: '/' }, eth0: { type: 'nic', network: 'br0' } } },
    ] : [vm], getInstance: pinnedClient.getInstance,
    listNetworks: async () => scenario.startsWith('topology') ? [{ name: 'br0', managed: true, type: 'bridge' }] : [], listProfiles: async () => [], listImages: async () => [], listStoragePools: async () => { if (scenario === 'topology-partial') throw new Error('Synthetic unavailable pool'); return scenario.startsWith('topology') ? [{ name: 'shared', driver: 'ceph', status: 'Created' }] : []; },
    listNetworkForwards: async () => [{ listen_address: '203.0.113.1', ports: [{ protocol: 'tcp', listen_port: '443', target_address: '10.20.0.2', target_port: '443' }] }],
    listClusterMembers: async () => scenario === 'topology-last-member' ? [{ server_name: 'member-a', status: 'Online' }] : [{ server_name: 'member-a', status: 'Online' }, { server_name: 'member-b', status: 'Online' }],
    getResources: async () => ({}), getCluster: async () => ({ enabled: scenario.startsWith('topology') }), listSnapshots: async () => [],
    instanceAction: async (name, action) => { instanceActions.push({ name, action }); if (scenario === 'topology-history-failure') throw Object.assign(new Error('Synthetic request outcome not confirmed'), { statusCode: 502, expose: true }); if (scenario.startsWith('topology-history')) instanceStates.set(name, action === 'stop' ? 'Stopped' : 'Running'); return {}; },
    updateClusterMemberState: async (name, action) => { memberActions.push({ name, action }); return {}; },
    createSnapshot: async (name, snapshot) => { snapshots.push({ name, snapshot }); if (scenario === 'topology-change-during-recovery') placement = 'member-b'; return {}; },
    execNonInteractive: async () => {
      if (scenario === 'agent') throw new Error("VM agent isn't currently running PRIVATE");
      return { returnCode: 0, stdout: 'incus-control-connection-ok\n' };
    },
  };
  const { app, dir } = await makeApp({ clientFactory: async () => client, anvilonixUrl: '',
    anvilonixStatusToken: '', anvilonixTriggerToken: '', anvilonixPublicUrl: '', fetchAnvilonixStatus: async () => scenario === 'topology-recovery' ? {
      sources: [{ id: 'backup-source', type: 'incus', apiUrl: `https://127.0.0.1:${incusPort}`, fingerprint, token: 'PRIVATE' }],
      resources: [{ sourceId: 'backup-source', instance: 'test-vm', latestBackup: { createdAt: new Date(Date.now() - 3600000).toISOString(), name: 'PRIVATE' }, lastRun: { status: 'success', remoteStatus: 'success', error: 'PRIVATE' } }],
    } : null });
  const admin = await loggedInAgent(app);
  const { body: target } = await admin.post('/api/servers').send({ name: 'Browser test environment', apiUrl: `https://127.0.0.1:${incusPort}`, fingerprint });
  if (scenario.startsWith('topology')) app.locals.loadBalancerStore = { list: () => [] };
  if (scenario.startsWith('topology-alerts')) {
    const evaluatedAt = new Date(Date.now() - (scenario === 'topology-alerts-stale' ? 600000 : 0)).toISOString();
    const signal = (rule, subject, severity, title, serverId = target.id) => ({ key: `${serverId}:${rule}:${subject}`, serverId, rule, subject, severity, title, message: 'Synthetic alert evidence', state: 'active', firstSeen: evaluatedAt, lastSeen: evaluatedAt });
    const alerts = [signal('member-storage-pressure', 'member-a/shared', 'critical', 'Member pool pressure'), signal('instance-disk-pressure', 'test-vm', 'warning', 'Guest disk pressure'), signal('server-unreachable', '', 'critical', 'Environment API signal'), signal('gitops-stale-drift', 'drift-123', 'warning', 'Pending drift mentions test-vm'), signal('instance-down', 'test-vm', 'critical', 'OTHER ENVIRONMENT', 'other-server')];
    await app.locals.alertStore.persistEvaluation({ active: Object.fromEntries(alerts.map(alert => [alert.key, alert])), historyAppend: [], evaluatorState: {}, evaluation: { startedAt: evaluatedAt, completedAt: evaluatedAt, serverIds: [target.id] } });
    await app.locals.topologyDeclarations.save(target.id, { label: 'Public site', url: 'https://site.example.com/', dependsOn: ['inst:test-vm'] });
    if (scenario === 'topology-alerts-unavailable') app.locals.alertStore = { topologySnapshot: async () => { throw new Error('PRIVATE synthetic source failure'); } };
  }
  const dashboard = http.createServer(app);
  const consoleWs = attachConsole(dashboard, { tickets: app.locals.consoleTickets, consoleSessions: app.locals.consoleSessions,
    getServerStore: () => app.locals.serverStore, loadCreds: async () => ({ cert, key }) });
  const dashboardPort = await listen(dashboard);
  const sockets = new Set();
  const proxy = http.createServer((req, res) => {
    const upstream = http.request({ hostname: '127.0.0.1', port: dashboardPort, method: req.method, path: req.url, headers: req.headers }, response => {
      res.writeHead(response.statusCode, response.headers); response.pipe(res);
    });
    upstream.on('error', () => { res.statusCode = 502; res.end(); }); req.pipe(upstream);
  });
  proxy.on('upgrade', (req, socket, head) => {
    sockets.add(socket); socket.on('close', () => sockets.delete(socket));
    if (scenario === 'blocked') { socket.end('HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n'); return; }
    const upstream = net.connect(dashboardPort, '127.0.0.1', () => {
      upstream.write(`${req.method} ${req.url} HTTP/1.1\r\n${Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')}\r\n\r\n`);
      if (head.length) upstream.write(head); socket.pipe(upstream).pipe(socket);
    });
    sockets.add(upstream); upstream.on('close', () => sockets.delete(upstream));
    upstream.on('error', () => socket.destroy()); socket.on('error', () => upstream.destroy()); socket.on('close', () => upstream.destroy());
  });
  const port = await listen(proxy);
  return {
    url: `http://127.0.0.1:${port}`, serverId: target.id,
    busy: () => app.locals.consoleSessions.busy(target.id, vm.name),
    stats: () => ({ inputFrames, cancelledOperations, instanceActions: [...instanceActions], memberActions: [...memberActions], snapshots: [...snapshots] }),
    changePlacement: name => { placement = name; },
    async close() {
      for (const socket of sockets) socket.destroy();
      for (const wss of [consoleWs, incusWs]) { for (const ws of wss.clients) ws.terminate(); wss.close(); }
      for (const server of [proxy, dashboard, incus]) { server.close(); server.closeAllConnections?.(); }
      await rm(tlsDir, { recursive: true, force: true });
      await rm(dir, { recursive: true, force: true });
    },
  };
}
