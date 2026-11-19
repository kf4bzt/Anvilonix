import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { loadConfig, saveConfig } from '../lib/config.js';
import { makeApp, loggedInAgent } from './_agent.js';

async function withCert(dir, configPath) {
  const crt = join(dir, 'client.crt'), key = join(dir, 'client.key');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '30', '-keyout', key, '-out', crt, '-subj', '/CN=anvilonix-control'], { stdio: 'ignore' });
  const cfg = await loadConfig(configPath);
  cfg.incus.clientCertPath = crt; cfg.incus.clientKeyPath = key;
  await saveConfig(configPath, cfg);
  return { crt, key };
}

test('an administrator reads the client certificate and its fingerprint, never the key', async () => {
  const { app, dir, configPath } = await makeApp({ users: [{ username: 'viewer', role: 'viewer' }] });
  const { crt, key } = await withCert(dir, configPath);
  const agent = await loggedInAgent(app);
  const res = await agent.get('/api/client-certificate');
  assert.equal(res.status, 200);
  const want = new X509Certificate(readFileSync(crt));
  assert.equal(res.body.fingerprint, want.fingerprint256.replace(/:/g, '').toLowerCase());
  assert.match(res.body.fingerprint, /^[0-9a-f]{64}$/);
  assert.match(res.body.pem, /^-----BEGIN CERTIFICATE-----/);
  assert.match(res.body.subject, /anvilonix-control/);
  assert.equal(res.headers['cache-control'], 'no-store');
  const keyBody = readFileSync(key, 'utf8').split('\n')[1];
  assert.ok(!JSON.stringify(res.body).includes(keyBody));
  assert.ok(!/PRIVATE KEY/.test(JSON.stringify(res.body)));

  const viewer = await loggedInAgent(app, 'pw', 'viewer');
  assert.equal((await viewer.get('/api/client-certificate')).status, 403);
});

test('a missing client certificate is reported, not a server error', async () => {
  const { app, dir, configPath } = await makeApp();
  const cfg = await loadConfig(configPath);
  cfg.incus.clientCertPath = join(dir, 'missing.crt');
  await saveConfig(configPath, cfg);
  const res = await (await loggedInAgent(app)).get('/api/client-certificate');
  assert.equal(res.status, 404);
  assert.match(res.body.error, /no client certificate/);
});
