import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { loadConfig, saveConfig } from '../lib/config.js';
import { createUserStore, USERNAME_RE } from '../lib/userStore.js';
import { hashPassword } from '../auth/auth.js';

const configPath = process.env.CONFIG_PATH || 'config.json';
const usersPath = process.env.USERS_PATH || 'data/users.json';
// Two sequential rl.question() calls against a *piped* (non-TTY) stdin hangs
// indefinitely on the second call on Node 26.8.1 — reproduces reliably,
// surfacing only as an "unsettled top-level await" warning with no other
// error. Async-iterating the same interface instead (same two-prompt UX)
// does not hang, against either piped input or immediate EOF.
const rl = createInterface({ input: stdin, output: stdout });
const answers = [];
stdout.write('Admin username: ');
for await (const line of rl) {
  answers.push(line);
  if (answers.length >= 2) break;
  stdout.write('Admin password: ');
}
rl.close();
const username = (answers[0] || '').trim();
const pw = answers[1] || '';
if (!username || !pw) { console.error('Username and password are required.'); process.exit(1); }
if (!USERNAME_RE.test(username)) {
  console.error('Username may only contain letters, numbers, and . _ - characters.');
  process.exit(1);
}

const cfg = await loadConfig(configPath);
if (!cfg.sessionSecret) { cfg.sessionSecret = randomBytes(32).toString('hex'); await saveConfig(configPath, cfg); }

const users = createUserStore(usersPath);
try {
  await users.add({ username, passwordHash: await hashPassword(pw), role: 'admin' });
} catch (err) {
  console.error(err.message === 'username exists' ? `User "${username}" already exists.` : err.message);
  process.exit(1);
}
console.log(`Created admin "${username}". Start with: npm start`);
