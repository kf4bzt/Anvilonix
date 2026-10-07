import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import https from 'node:https';
import { once } from 'node:events';
import { X509Certificate } from 'node:crypto';
import { createCephHttpsTransport } from '../lib/cephTransport.js';

async function startTlsServer() {
  const dir = mkdtempSync(join(tmpdir(), 'ceph-pin-'));
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost',
    '-keyout', join(dir, 'k.pem'), '-out', join(dir, 'c.pem')], { stdio: 'ignore' });
  const cert = readFileSync(join(dir, 'c.pem'));
  const fingerprint = new X509Certificate(cert).fingerprint256;
  const seenAuth = [];
  const server = https.createServer({ cert, key: readFileSync(join(dir, 'k.pem')) }, (req, res) => {
    seenAuth.push(req.headers.authorization);
    res.setHeader('content-type', 'application/json');
    res.end('{"ok":true}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, fingerprint, seenAuth, url: `https://127.0.0.1:${server.address().port}` };
}

test('Ceph transport never sends the API key to a server with a mismatched certificate', async () => {
  const s = await startTlsServer();
  try {
    const request = createCephHttpsTransport({ url: s.url, fingerprint: 'aa'.repeat(32), apiUser: 'u', apiKey: 'secret' });
    await assert.rejects(request({ method: 'GET', path: '/server' }), (e) => e.statusCode === 502 && /fingerprint mismatch/.test(e.message));
    assert.deepEqual(s.seenAuth, []);
  } finally { s.server.close(); s.server.closeAllConnections?.(); }
});

test('Ceph transport authenticates and returns JSON when the certificate matches', async () => {
  const s = await startTlsServer();
  try {
    const request = createCephHttpsTransport({ url: s.url, fingerprint: s.fingerprint, apiUser: 'u', apiKey: 'secret' });
    const res = await request({ method: 'GET', path: '/server' });
    assert.deepEqual(res, { statusCode: 200, json: { ok: true } });
    assert.equal(s.seenAuth[0], `Basic ${Buffer.from('u:secret').toString('base64')}`);
  } finally { s.server.close(); s.server.closeAllConnections?.(); }
});
