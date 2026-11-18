// The host inventory: for each Incus connection (Control server id), which SSH address
// each cluster member is reached on and the host key that was reviewed and pinned for it.
// A standalone server has one entry under the reserved member name `_server`.
import { readFile, writeFile, rename, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { validAddress, validPort, HOST_KEY_TYPES } from './sshKeys.js';

export const STANDALONE = '_server';
const CONNECTION = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;
const MEMBER = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;

export const validConnection = (v) => typeof v === 'string' && CONNECTION.test(v);
export const validMember = (v) => v === STANDALONE || (typeof v === 'string' && MEMBER.test(v));

export function createInventory(path) {
  let chain = Promise.resolve();
  const locked = (fn) => {
    const result = chain.then(fn, fn);
    chain = result.then(() => {}, () => {});
    return result;
  };

  async function read() {
    try {
      const data = JSON.parse(await readFile(path, 'utf8'));
      return Array.isArray(data.hosts) ? data.hosts : [];
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err;
    }
  }
  async function write(hosts) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    await writeFile(tmp, `${JSON.stringify({ hosts }, null, 2)}\n`, { mode: 0o600 });
    await rename(tmp, path);
  }

  return {
    list: () => locked(read),
    async get(connection, member) {
      return (await locked(read)).find((h) => h.connection === connection && h.member === member) || null;
    },
    put(entry) {
      if (!validConnection(entry.connection) || !validMember(entry.member)) throw Object.assign(new Error('invalid connection or member'), { status: 400 });
      if (!validAddress(entry.address) || !validPort(entry.port)) throw Object.assign(new Error('invalid address or port'), { status: 400 });
      if (!HOST_KEY_TYPES.includes(entry.hostKey?.type)) throw Object.assign(new Error('invalid host key'), { status: 400 });
      return locked(async () => {
        const hosts = (await read()).filter((h) => !(h.connection === entry.connection && h.member === entry.member));
        const saved = {
          connection: entry.connection, member: entry.member, address: entry.address, port: entry.port,
          hostKey: { type: entry.hostKey.type, key: entry.hostKey.key, fingerprint: entry.hostKey.fingerprint },
          pinnedAt: entry.pinnedAt, pinnedBy: entry.pinnedBy || null,
        };
        hosts.push(saved);
        hosts.sort((a, b) => a.connection.localeCompare(b.connection) || a.member.localeCompare(b.member));
        await write(hosts);
        return saved;
      });
    },
    remove(connection, member) {
      return locked(async () => {
        const hosts = await read();
        const kept = hosts.filter((h) => !(h.connection === connection && h.member === member));
        if (kept.length === hosts.length) return false;
        await write(kept);
        return true;
      });
    },
  };
}
