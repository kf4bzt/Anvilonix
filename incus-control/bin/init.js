import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { loadConfig, saveConfig } from '../lib/config.js';
import { createUserStore, USERNAME_RE } from '../lib/userStore.js';
import { hashPassword } from '../auth/auth.js';
import { dataPath } from '../lib/dataDir.js';

const configPath = process.env.CONFIG_PATH || 'config.json';
const usersPath = process.env.USERS_PATH || dataPath('users.json');
const rl = createInterface({ input: stdin, output: stdout });
const username = (await rl.question('Admin username: ')).trim();
const pw = await rl.question('Admin password: ');
rl.close();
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
