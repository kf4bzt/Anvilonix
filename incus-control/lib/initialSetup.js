import { randomBytes, timingSafeEqual, createHash } from 'node:crypto';
import { readFile, writeFile, unlink, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { hashPassword } from '../auth/auth.js';
import { USERNAME_RE } from './userStore.js';

const fail = (message, statusCode) => { throw Object.assign(new Error(message), { statusCode, expose: true }); };
// Compare digests so token length differences do not leak through timing.
const sameToken = (a, b) => timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());

export function validateInitialAdmin(username, password) {
  if (typeof username !== 'string' || !username.trim() || username.trim().length > 64 || !USERNAME_RE.test(username.trim())) {
    fail('Username must be 1–64 letters, numbers, or . _ - characters.', 400);
  }
  if (typeof password !== 'string' || password.length < 12 || password.length > 1024) fail('Password must be 12–1024 characters.', 400);
  return { username: username.trim(), password };
}

// First administrator for a new install, created either from INITIAL_ADMIN_* settings
// at startup or through a one-time setup token. Both paths work only while no users
// exist; `bin/init.js` remains the interactive alternative.
export function createInitialSetup({ getUserStore, tokenPath, env = process.env, log = console.log, newToken = () => randomBytes(24).toString('base64url') }) {
  let token = null;
  let pending = Promise.resolve();
  // Serialize creation so two concurrent requests cannot both see an empty store.
  const exclusive = (task) => { const run = pending.then(task, task); pending = run.catch(() => {}); return run; };
  const isEmpty = async () => (await getUserStore().list()).length === 0;
  const clearToken = async () => {
    token = null;
    await unlink(tokenPath).catch((err) => { if (err.code !== 'ENOENT') throw err; });
  };

  async function configuredAdmin() {
    const username = env.INITIAL_ADMIN_USERNAME;
    if (!username) return null;
    let password = env.INITIAL_ADMIN_PASSWORD;
    if (env.INITIAL_ADMIN_PASSWORD_FILE) password = (await readFile(env.INITIAL_ADMIN_PASSWORD_FILE, 'utf8')).replace(/\r?\n$/, '');
    if (!password) fail('INITIAL_ADMIN_USERNAME is set without INITIAL_ADMIN_PASSWORD_FILE or INITIAL_ADMIN_PASSWORD.', 500);
    return validateInitialAdmin(username, password);
  }

  return {
    async start() {
      return exclusive(async () => {
        if (!(await isEmpty())) { await clearToken(); return { required: false }; }
        const admin = await configuredAdmin();
        if (admin) {
          await getUserStore().add({ username: admin.username, passwordHash: await hashPassword(admin.password), role: 'admin' });
          await clearToken();
          log(`[setup] Created initial administrator "${admin.username}" from INITIAL_ADMIN_* settings.`);
          return { required: false, created: admin.username };
        }
        token = newToken();
        await mkdir(dirname(tokenPath), { recursive: true });
        await writeFile(tokenPath, token + '\n', { mode: 0o600 });
        log(`[setup] No users exist. Create the first administrator in the Anvilonix Dashboard with setup token: ${token}`);
        log(`[setup] The token is also stored in ${tokenPath}. Alternatively run: node bin/init.js`);
        return { required: true };
      });
    },
    async status() { return { required: await isEmpty() }; },
    async createAdmin(input) {
      return exclusive(async () => {
        if (!(await isEmpty())) fail('Setup is already complete. Sign in instead.', 409);
        if (!token) fail('Setup is not available. Restart Incus Control to issue a setup token.', 409);
        if (typeof input?.token !== 'string' || input.token.length > 256 || !sameToken(input.token, token)) fail('Setup token is incorrect.', 403);
        const admin = validateInitialAdmin(input.username, input.password);
        const user = await getUserStore().add({ username: admin.username, passwordHash: await hashPassword(admin.password), role: 'admin' });
        await clearToken();
        log(`[setup] Created initial administrator "${user.username}" with the setup token.`);
        return { username: user.username, role: user.role };
      });
    },
  };
}
