// Devices that receive alerts as push notifications, and this installation's VAPID key pair
// (made on first use). Each device belongs to the person who turned it on. The file holds a
// private key, so it is written owner-only.
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomBytes } from 'node:crypto';
import { generateVapidKeys } from './webPush.js';

export const MAX_DEVICES = 50, MAX_PER_USER = 10;
const SEVERITIES = ['info', 'warning', 'critical'];
const fail = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode, expose: true }); };

export function createPushStore(path, { clock = () => Date.now() } = {}) {
  let queue = Promise.resolve();
  async function read() {
    try { const d = JSON.parse(await readFile(path, 'utf8')); d.devices = Array.isArray(d.devices) ? d.devices : []; return d; }
    catch (e) { if (e.code === 'ENOENT') return { schemaVersion: 1, vapid: null, subject: null, devices: [] }; throw e; }
  }
  async function write(data) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    await rename(tmp, path);
  }
  function mutate(fn) {
    const run = queue.then(async () => { const data = await read(); const result = await fn(data); await write(data); return result; });
    queue = run.catch(() => {});
    return run;
  }
  const now = () => new Date(clock()).toISOString();

  return {
    // The key pair, made and saved the first time it is needed.
    async vapid() {
      const d = await read();
      if (d.vapid?.publicKey && d.vapid?.privateKey) return d.vapid;
      return mutate((data) => { data.vapid ||= generateVapidKeys(); return data.vapid; });
    },
    // The VAPID contact: the Dashboard address the newest device was turned on from.
    async subject() { return (await read()).subject || 'mailto:alerts@example.com'; },
    async list() { return (await read()).devices; },
    // Adds a device, or updates it when the browser sends the same endpoint again.
    async save({ username, endpoint, keys, label, minSeverity, subject }) {
      if (!SEVERITIES.includes(minSeverity)) fail('Choose info, warning or critical');
      const name = typeof label === 'string' ? label.trim().slice(0, 60) : '';
      if (!name) fail('Name this device');
      return mutate((data) => {
        if (typeof subject === 'string' && /^https:\/\/[^\s/]+$/.test(subject) && subject.length <= 200) data.subject = subject;
        const found = data.devices.find((x) => x.endpoint === endpoint);
        if (found) { Object.assign(found, { username, keys, label: name, minSeverity, updatedAt: now() }); return found; }
        if (data.devices.length >= MAX_DEVICES) fail(`At most ${MAX_DEVICES} devices can receive push notifications`, 409);
        if (data.devices.filter((x) => x.username === username).length >= MAX_PER_USER) fail(`At most ${MAX_PER_USER} devices per person; remove one first`, 409);
        const device = { id: randomBytes(8).toString('hex'), username, endpoint, keys, label: name, minSeverity, createdAt: now(), lastSentAt: null, lastError: null };
        data.devices.push(device);
        return device;
      });
    },
    async remove(id, { username, admin = false }) {
      return mutate((data) => {
        const d = data.devices.find((x) => x.id === id);
        if (!d || (!admin && d.username !== username)) return false;
        data.devices = data.devices.filter((x) => x !== d);
        return true;
      });
    },
    // Records each send: when it worked, or why not; a device the browser dropped is removed.
    async recordResults(results) {
      if (!results.length) return;
      return mutate((data) => {
        for (const { id, result } of results) {
          const d = data.devices.find((x) => x.id === id);
          if (!d) continue;
          if (result.ok) Object.assign(d, { lastSentAt: now(), lastError: null });
          else if (result.gone) data.devices = data.devices.filter((x) => x !== d);
          else d.lastError = { at: now(), message: String(result.error).slice(0, 200) };
        }
      });
    },
  };
}
