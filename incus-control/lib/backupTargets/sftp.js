import { dirname } from 'node:path';
import SftpClient from 'ssh2-sftp-client';

export function sftpUploader(config, secret) {
  const base = String(config.path || '.').replace(/\/+$/, '');
  const connectOpts = {
    host: config.host,
    port: config.port ? Number(config.port) : 22,
    username: config.username,
    ...(secret.privateKey ? { privateKey: secret.privateKey } : { password: secret.password }),
  };
  async function withClient(fn) {
    const c = new SftpClient();
    await c.connect(connectOpts);
    try { return await fn(c); } finally { c.end(); }
  }
  return {
    async upload(stream, key) {
      await withClient(async (c) => { const full = `${base}/${key}`; await c.mkdir(dirname(full), true).catch(() => {}); await c.put(stream, full); });
    },
    async list(prefix) {
      return withClient(async (c) => {
        const dir = `${base}/${prefix}`.replace(/\/+$/, '');
        const items = await c.list(dir).catch(() => []);
        return items.map((i) => `${String(prefix).replace(/\/+$/, '')}/${i.name}`);
      });
    },
    async remove(key) { await withClient((c) => c.delete(`${base}/${key}`)); },
    async test() { await withClient((c) => c.list(base)); },
  };
}
