import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto';
import { createDeployClient } from './deployClient.js';

const invalid = message => Object.assign(new Error(message), { statusCode: 400 });
export function validateConnection(input) {
  if (!input || typeof input !== 'object') throw invalid('Connection settings required');
  let url;
  try { url = new URL(input.url); } catch { throw invalid('Enter a complete Incus Control URL, including http:// or https://'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw invalid('Use an HTTP(S) URL without embedded credentials, query or fragment');
  // An API token (anx_...) instead of a username and password.
  if (typeof input.token === 'string' && input.token) {
    if (!/^anx_[a-f0-9]{12}_[A-Za-z0-9_-]{43}$/.test(input.token.trim())) throw invalid('That is not an Incus Control API token (they start with anx_)');
    return { url: url.href.replace(/\/+$/, ''), token: input.token.trim() };
  }
  if (typeof input.username !== 'string' || !input.username.trim() || input.username.length > 200) throw invalid('Control username and password, or an API token, required');
  if (typeof input.password !== 'string' || !input.password || input.password.length > 4096) throw invalid('Control password required (maximum 4096 characters)');
  return { url: url.href.replace(/\/+$/, ''), username: input.username.trim(), password: input.password };
}

export async function createConnectionSettings({ path, secret, defaults = {}, clientFactory = createDeployClient }) {
  // The runtime session secret remains outside the data volume (Kubernetes Secret).
  const key = scryptSync(secret, 'anvilonix-deploy-connection-v1', 32);
  let current = defaults.url && defaults.token ? { url: defaults.url, token: defaults.token } : defaults.url && defaults.username && defaults.password ? { url: defaults.url, username: defaults.username, password: defaults.password } : null;
  let source = current ? 'environment' : 'disconnected';
  let client;
  let queue = Promise.resolve();
  try {
    const record = JSON.parse(await readFile(path, 'utf8'));
    if (record.version !== 1) throw new Error('Unsupported connection settings version');
    if (record.disabled === true) { current = null; source = 'disconnected'; }
    else {
      const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(record.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(record.tag, 'base64'));
      current = validateConnection(JSON.parse(Buffer.concat([decipher.update(Buffer.from(record.data, 'base64')), decipher.final()]).toString('utf8')));
      source = 'saved';
    }
  } catch (error) { if (error.code !== 'ENOENT') throw new Error('Cannot decrypt saved Control settings. Restore the original SESSION_SECRET and data file before restarting.'); }
  function makeClient(connection) { return clientFactory({ baseUrl: connection.url, username: connection.username, password: connection.password, token: connection.token }); }
  async function persist(connection) {
    let record = { version: 1, disabled: true };
    if (connection) {
      const iv = randomBytes(12), cipher = createCipheriv('aes-256-gcm', key, iv);
      const data = Buffer.concat([cipher.update(JSON.stringify(connection)), cipher.final()]);
      record = { version: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
    }
    await mkdir(dirname(path), { recursive: true });
    await writeFile(`${path}.tmp`, JSON.stringify(record), { mode: 0o600 });
    await rename(`${path}.tmp`, path);
    current = connection; source = connection ? 'saved' : 'disconnected'; client = undefined;
  }
  function mutate(action) { const result = queue.then(action); queue = result.catch(() => {}); return result; }
  function candidate(input) {
    const url = typeof input?.url === 'string' ? input.url.replace(/\/+$/, '') : '';
    const username = typeof input?.username === 'string' ? input.username.trim() : '';
    // Never forward a retained password to a different host or account.
    if (input?.password !== undefined && typeof input.password !== 'string') throw invalid('Control password must be text');
    const sameUrl = current && url === current.url.replace(/\/+$/, '');
    if (input?.token !== undefined && typeof input.token !== 'string') throw invalid('API token must be text');
    // A saved token is kept when the URL is unchanged and no account is entered instead.
    const token = input?.token || (!username && sameUrl && current.token ? current.token : '');
    if (token) return validateConnection({ url, token });
    const password = input?.password || (sameUrl && username === current.username ? current.password : '');
    return validateConnection({ url, username, password });
  }
  async function verify(connection) {
    const candidateClient = makeClient(connection);
    try {
      const identity = await candidateClient.login();
      if (!['operator', 'admin'].includes(identity?.role)) throw new Error('role');
      const servers = await candidateClient.listServers();
      if (!Array.isArray(servers)) throw new Error('response');
      return { ok: true, serverCount: servers.length };
    } catch (error) {
      // 422, not 502: a reverse proxy in front of Deploy often replaces 5xx bodies, which hid this message.
      if (error?.twoFactor || error?.tokenRejected) throw Object.assign(new Error(error.message), { statusCode: 422 });
      throw Object.assign(new Error('Connection failed. Check the Incus Control URL (its API, for example http://incus-control:8080, not the Anvilonix Dashboard), its TLS certificate, and an operator or admin account.'), { statusCode: 422 });
    }
  }
  return {
    describe() { return { configured: !!current, url: current?.url || '', username: current?.username || '', hasPassword: !!current?.password, auth: current?.token ? 'token' : current ? 'account' : null, tokenPrefix: current?.token ? current.token.slice(0, 16) : '', source }; },
    getClient() {
      if (!current) throw Object.assign(new Error('Connect to Incus Control in Settings first'), { statusCode: 503 });
      return client ||= makeClient(current);
    },
    async test(input) { return verify(candidate(input)); },
    save(input) { return mutate(async () => { const next = candidate(input); await verify(next); await persist(next); return this.describe(); }); },
    disconnect() { return mutate(async () => { await persist(null); return this.describe(); }); },
  };
}
