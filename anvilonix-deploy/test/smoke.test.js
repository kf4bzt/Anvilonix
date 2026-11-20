import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// server.js starts on import, so run it as a process against throwaway data.
test('the server starts on empty data and answers /healthz', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-deploy-'));
  const port = String(20000 + Math.floor(Math.random() * 20000));
  const child = spawn(process.execPath, ['server.js'], {
    cwd: new URL('..', import.meta.url).pathname,
    env: {
      PATH: process.env.PATH, HOST: '127.0.0.1', PORT: port,
      SESSION_SECRET: 'x'.repeat(32), CONFIG_PATH: join(dir, 'config.json'),
      USERS_PATH: join(dir, 'users.json'), TEMPLATES_PATH: join(dir, 'custom-templates.json'),
      DEPLOYMENTS_PATH: join(dir, 'deployments.json'), CONNECTION_SETTINGS_PATH: join(dir, 'connection-settings.json'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  t.after(async () => { child.kill(); await rm(dir, { recursive: true, force: true }); });

  let body;
  for (let i = 0; i < 50 && !body; i++) {
    await new Promise((r) => setTimeout(r, 100));
    body = await fetch(`http://127.0.0.1:${port}/healthz`).then((r) => r.json()).catch(() => undefined);
  }
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual(body, { ok: true, app: 'anvilonix-deploy', version }, output);
  assert.equal((await fetch(`http://127.0.0.1:${port}/api/deployments`)).status, 401);
});
