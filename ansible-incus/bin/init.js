import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { stdin, stdout } from 'node:process';
import { loadConfig, saveConfig } from '../lib/config.js';
import { hashPassword } from '../auth/auth.js';

const configPath = process.env.CONFIG_PATH || 'config.json';
const rl = createInterface({ input: stdin, output: stdout });
const pw = await rl.question('Set a login password: ');
rl.close();
if (!pw) { console.error('Password cannot be empty.'); process.exit(1); }

const cfg = await loadConfig(configPath);
cfg.passwordHash = await hashPassword(pw);
if (!cfg.sessionSecret) cfg.sessionSecret = randomBytes(32).toString('hex');
await saveConfig(configPath, cfg);
console.log(`Wrote ${configPath}. Start with: npm start`);
