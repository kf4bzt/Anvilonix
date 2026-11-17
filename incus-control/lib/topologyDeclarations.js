import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export function validateTopologyService(input) {
  const label = typeof input?.label === 'string' ? input.label.trim() : '';
  if (!label || label.length > 80) return { error: 'service label must be 1–80 characters' };
  if (input.url !== undefined && typeof input.url !== 'string') return { error: 'service URL must be text' };
  const rawUrl = typeof input.url === 'string' ? input.url.trim() : '';
  let url = '';
  if (rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash || rawUrl.length > 2048) throw new Error();
      url = parsed.href;
    } catch { return { error: 'use an HTTP(S) service URL without credentials, query strings, or fragments' }; }
  }
  if (!Array.isArray(input.dependsOn) || !input.dependsOn.length || input.dependsOn.length > 50
    || input.dependsOn.some(id => typeof id !== 'string' || id.length > 1024 || [...id].some(char => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)
      || !/^(host|pool|net|iface|inst|lb|fwd|endpoint|service):.+/.test(id))) {
    return { error: 'select 1–50 dependency resources' };
  }
  return { value: { label, url, dependsOn: [...new Set(input.dependsOn)] } };
}

const revisionOf = (all, serverId) => createHash('sha256').update(JSON.stringify(all.filter(row => row.serverId === serverId).sort((a,b) => a.id.localeCompare(b.id)))).digest('hex');
export function createTopologyDeclarationStore(path) {
  let pending = Promise.resolve();
  async function read() {
    try {
      const value = JSON.parse(await readFile(path, 'utf8'));
      if (value.schemaVersion !== 1 || !Array.isArray(value.services) || value.services.some(row => !row || typeof row.id !== 'string' || typeof row.serverId !== 'string')) throw new Error();
      return value.services;
    } catch (error) {
      if (error.code === 'ENOENT') return [];
      throw new Error('Topology declarations could not be read');
    }
  }
  const mutate = (fn, serverId, expectedRevision) => {
    const result = pending.then(async () => {
      const all = await read();
      if (expectedRevision !== undefined && expectedRevision !== revisionOf(all, serverId)) throw Object.assign(new Error('Service declarations changed. Refresh and review again.'), { statusCode: 412, expose: true });
      const value = fn(all);
      await mkdir(dirname(path), { recursive: true });
      const temporary = `${path}.${randomUUID()}.tmp`;
      await writeFile(temporary, JSON.stringify({ schemaVersion: 1, services: all }, null, 2) + '\n', { mode: 0o600 });
      await rename(temporary, path);
      return value;
    });
    pending = result.catch(() => {});
    return result;
  };
  return {
    async list(serverId) { await pending; return (await read()).filter(service => service.serverId === serverId); },
    async view(serverId) { await pending; const all = await read(); return { schemaVersion: 1, revision: revisionOf(all, serverId), services: all.filter(row => row.serverId === serverId) }; },
    save(serverId, value, id, expectedRevision) {
      return mutate(all => {
        const existing = id ? all.find(service => service.id === id && service.serverId === serverId) : null;
        if (id && !existing) return null;
        if (!existing && all.filter(service => service.serverId === serverId).length >= 500) throw new Error('service declaration limit reached');
        const record = { id: existing?.id || randomUUID(), serverId, ...value,
          createdAt: existing?.createdAt || new Date().toISOString(), updatedAt: new Date().toISOString() };
        if (existing) all[all.indexOf(existing)] = record; else all.push(record);
        return record;
      }, serverId, expectedRevision);
    },
    remove(serverId, id, expectedRevision) {
      return mutate(all => {
        const index = all.findIndex(service => service.serverId === serverId && service.id === id);
        if (index === -1) return false;
        all.splice(index, 1); return true;
      }, serverId, expectedRevision);
    },
  };
}
