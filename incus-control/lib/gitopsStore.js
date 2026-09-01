// Per-server GitOps repo config + persisted drift items. Same mutate()/tmp-rename-write
// skeleton every store in this codebase uses; the config half mirrors lib/backupStore.js's
// target CRUD exactly (tokenEnc stripped on every external read, present only on the raw
// internal read used to decrypt-and-fetch).
//
// Drift items are NOT stored in the short-lived pendingActionTickets Map (see
// lib/wsTickets.js) — that store is sized for a live chat session approved within minutes,
// not a dashboard reviewed between reconcile ticks (default every 10 minutes). A drift item
// durably IS its own "pending action" record here; recordDrift() replaces a server's current
// set each tick (an item no longer detected just doesn't reappear), and approve()/reject()
// consume one item at a time, same one-shot semantics the ticket store already has.
import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { dirname } from 'node:path';
import { randomUUID } from 'node:crypto';

// A server's declared-files directory within its repo: the admin-set override if present,
// otherwise `servers/<server-name>`. Shared by the reconciler's walk and the file editor's
// routes so both ever compute the identical path from the identical inputs.
export function basePathFor(config, server) {
  return (config && config.path) || `servers/${server.name}`;
}

export function createGitopsStore(path) {
  let queue = Promise.resolve();

  async function read() {
    try { return JSON.parse(await readFile(path, 'utf8')); }
    catch (err) { if (err.code === 'ENOENT') return { schemaVersion: 1, configs: {}, drift: {}, managed: {} }; throw err; }
  }
  async function write(data) {
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.tmp`;
    await writeFile(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    await rename(tmp, path);
  }
  function mutate(fn) {
    const run = queue.then(async () => { const data = await read(); const result = await fn(data); await write(data); return result; });
    queue = run.catch(() => {});
    return run;
  }
  const strip = ({ tokenEnc: _tokenEnc, ...safe }) => ({ ...safe, tokenConfigured: !!_tokenEnc });

  return {
    async getConfig(serverId) {
      const d = await read();
      const cfg = (d.configs || {})[serverId];
      return cfg ? strip(cfg) : null;
    },
    // Internal-only: includes tokenEnc, for the reconciler to decrypt-and-fetch. Never
    // returned from a route handler to the client.
    async getConfigRaw(serverId) {
      const d = await read();
      return (d.configs || {})[serverId] || null;
    },
    async listConfigsRaw() {
      const d = await read();
      return Object.values(d.configs || {});
    },
    async setConfig(serverId, patch) {
      return mutate((data) => {
        data.configs ||= {};
        const existing = data.configs[serverId] || { serverId, url: '', branch: 'main', path: '', enabled: false, intervalMinutes: 10, autoApplyInstanceConfig: false, tokenEnc: null, lastRunAt: null, lastOk: null, lastError: null };
        data.configs[serverId] = { ...existing, ...patch, serverId };
        return strip(data.configs[serverId]);
      });
    },
    async recordRun(serverId, { at, ok, error = null }) {
      return mutate((data) => {
        data.configs ||= {};
        if (!data.configs[serverId]) return null;
        data.configs[serverId] = { ...data.configs[serverId], lastRunAt: at, lastOk: ok, lastError: ok ? null : error };
        return strip(data.configs[serverId]);
      });
    },
    async recordDrift(serverId, items) {
      return mutate((data) => {
        data.drift ||= {};
        const nowIso = new Date().toISOString();
        // Preserve id/detectedAt for a resource that's still drifting in the same way (same
        // kind+resourceName) it was last tick, even if its intent/diff payload changed —
        // otherwise "how long has this been pending" (stale-drift alerting) is unmeasurable,
        // since every tick would mint a fresh id/timestamp for an unresolved condition. A
        // resource no longer detected this tick (resolved, or its file removed) just doesn't
        // reappear, no separate "resolved" bookkeeping needed.
        const previous = Object.values(data.drift).filter((d) => d.serverId === serverId);
        for (const id of Object.keys(data.drift)) if (data.drift[id].serverId === serverId) delete data.drift[id];
        for (const item of items) {
          const match = previous.find((p) => p.kind === item.kind && p.resourceName === item.resourceName);
          const id = match ? match.id : randomUUID();
          const detectedAt = match ? match.detectedAt : nowIso;
          data.drift[id] = { id, serverId, detectedAt, status: 'pending', ...item };
        }
        return true;
      });
    },
    async listDrift() {
      const d = await read();
      return Object.values(d.drift || {});
    },
    async getDrift(id) {
      const d = await read();
      return (d.drift || {})[id] || null;
    },
    // Removes and returns the item — same one-shot "consume" semantics as
    // lib/wsTickets.js, so a caller can't accidentally act on it twice.
    async consumeDrift(id) {
      return mutate((data) => {
        const item = (data.drift || {})[id];
        if (!item) return null;
        delete data.drift[id];
        return item;
      });
    },
    // "Managed" resources: instances/profiles that were actually created through a
    // GitOps-approved action. The reconciler only ever proposes deleting an instance whose
    // file was removed from the repo when it's in this set — never something a human created
    // by hand and simply never declared, even if its name happens to match nothing in the
    // repo.
    async markManaged(serverId, type, name) {
      return mutate((data) => {
        data.managed ||= {};
        // Merge onto the default shape rather than `||=` — a record created before the
        // networks/storagePools buckets existed (any server with GitOps-managed
        // instances/profiles from before this feature shipped) is missing those keys
        // entirely, not just empty, so a plain `||=` would never backfill them.
        data.managed[serverId] = { instances: [], profiles: [], networks: [], storagePools: [], ...(data.managed[serverId] || {}) };
        const bucket = data.managed[serverId][type] || (data.managed[serverId][type] = []);
        if (!bucket.includes(name)) bucket.push(name);
        return true;
      });
    },
    async unmarkManaged(serverId, type, name) {
      return mutate((data) => {
        const bucket = data.managed?.[serverId]?.[type];
        if (bucket) data.managed[serverId][type] = bucket.filter((n) => n !== name);
        return true;
      });
    },
    async getManaged(serverId) {
      const d = await read();
      return { instances: [], profiles: [], networks: [], storagePools: [], ...(d.managed?.[serverId] || {}) };
    },
    async flush() { return queue; },
  };
}
