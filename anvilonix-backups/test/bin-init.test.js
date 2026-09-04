import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const binInit = fileURLToPath(new URL('../bin/init.js', import.meta.url));

// This is an I/O/process-behavior bug (readline/promises' question() hanging
// on a second call against piped, non-TTY stdin — reproduced directly against
// Node 26.8.1 before writing this fix) — only spawning the real script with
// real piped stdin actually exercises it. A bounded timeout is the whole
// point: the unfixed script hangs indefinitely rather than erroring.
function runInit({ input, configPath, usersPath, timeoutMs = 5000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [binInit], {
      env: { ...process.env, CONFIG_PATH: configPath, USERS_PATH: usersPath },
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`bin/init.js did not exit within ${timeoutMs}ms (hung)`)); }, timeoutMs);
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    child.on('exit', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
    child.on('error', (err) => { clearTimeout(timer); reject(err); });
    child.stdin.write(input);
    child.stdin.end();
  });
}

test('creates the admin user from piped (non-TTY) stdin and exits 0 promptly, not hung', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-init-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const configPath = join(dir, 'config.json');
  const usersPath = join(dir, 'users.json');

  const { code, stdout } = await runInit({ input: 'testadmin\ntestpw123\n', configPath, usersPath });
  assert.equal(code, 0);
  assert.match(stdout, /Created admin "testadmin"/);

  const users = JSON.parse(await readFile(usersPath, 'utf8'));
  assert.equal(users.length, 1);
  assert.equal(users[0].username, 'testadmin');
  assert.ok(users[0].passwordHash);
});

test('empty/EOF stdin exits 1 with the "required" error promptly, not hung', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-init2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { code, stderr } = await runInit({ input: '', configPath: join(dir, 'config.json'), usersPath: join(dir, 'users.json') });
  assert.equal(code, 1);
  assert.match(stderr, /required/);
});

test('an invalid username exits 1 with the validation error', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-init3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { code, stderr } = await runInit({ input: 'bad user!\npw\n', configPath: join(dir, 'config.json'), usersPath: join(dir, 'users.json') });
  assert.equal(code, 1);
  assert.match(stderr, /may only contain/);
});
