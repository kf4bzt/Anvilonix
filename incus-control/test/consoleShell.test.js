import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { CONSOLE_COMMAND } from '../lib/consoleWs.js';

// The console must exec whatever shell the guest actually has. The old idiom
// `exec bash || exec sh` fails on Alpine (no bash): `exec` of a missing command
// exits the non-interactive shell with 127 BEFORE the `|| exec sh` fallback runs,
// so the console dies instead of using the guest's default shell.

test('CONSOLE_COMMAND resolves an existing shell via command -v (not exec-then-||)', () => {
  assert.deepEqual(CONSOLE_COMMAND, ['sh', '-c', 'exec "$(command -v bash || command -v ash || command -v sh)"']);
  assert.ok(!CONSOLE_COMMAND[2].includes('exec bash || exec sh'), 'must not use the fragile exec-then-|| idiom');
});

test('the resolver returns a real shell path and exits 0 when preferred shells are absent', () => {
  // Simulate bash+ash missing: only the final fallback resolves. The resolver
  // (the `command -v … || command -v … || command -v sh` core of CONSOLE_COMMAND)
  // must yield an actual shell path and exit 0 — no exec-not-found / 127.
  const out = execFileSync('sh', ['-c', 'command -v nosuch_a || command -v nosuch_b || command -v sh']).toString().trim();
  assert.match(out, /\/(sh|dash|bash|ash)$/);
});

test('regression: the OLD exec-then-|| idiom did not fall back (exits 127)', () => {
  // Documents the root cause: exec of a missing command exits before the || branch,
  // so `exec bash || exec sh` never reaches `exec sh` when bash is absent.
  let exit = 0;
  try { execFileSync('sh', ['-c', 'exec nosuch_shell_xyz || echo FALLBACK'], { stdio: 'pipe' }); }
  catch (e) { exit = e.status; }
  assert.equal(exit, 127);
});
