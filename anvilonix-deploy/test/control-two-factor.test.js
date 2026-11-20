import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDeployClient, TWO_FACTOR_MESSAGE } from '../lib/deployClient.js';
import { createConnectionSettings } from '../lib/connectionSettings.js';

// A Control whose account has two-factor sign-in on: /login answers twoFactorRequired.
async function fakeControl(t) {
  let logins = 0;
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/login') { logins++; res.statusCode = 401; return res.end(JSON.stringify({ error: 'two-factor code required', twoFactorRequired: true })); }
    res.statusCode = 401; res.end('{"error":"authentication required"}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => server.close(r)));
  return { url: `http://127.0.0.1:${server.address().port}`, logins: () => logins };
}

test('an account with two-factor is reported plainly, once, without retrying', async (t) => {
  const c = await fakeControl(t);
  const client = createDeployClient({ baseUrl: c.url, username: 'deploy', password: 'pw' });
  await assert.rejects(client.listServers(), (e) => e.twoFactor === true && e.message === TWO_FACTOR_MESSAGE);
  assert.equal(c.logins(), 1);
  assert.match(TWO_FACTOR_MESSAGE, /operator role\) without two-factor/);
});

test('the connection test explains two-factor instead of the generic failure', async (t) => {
  const c = await fakeControl(t);
  const dir = await mkdtemp(join(tmpdir(), 'deploy-2fa-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const settings = await createConnectionSettings({ path: join(dir, 'connection-settings.json'), secret: 's'.repeat(32) });
  await assert.rejects(settings.test({ url: c.url, username: 'alice', password: 'pw' }), (e) => e.message === TWO_FACTOR_MESSAGE && e.statusCode === 502);
});
