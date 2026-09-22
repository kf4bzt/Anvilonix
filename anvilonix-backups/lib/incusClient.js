import { createHttpsTransport, createIncusCall } from './incusTransport.js';

const enc = encodeURIComponent;

// Backups + restore client — trimmed from incus-control's much larger
// incusClient.js, which also covers networks, storage pools, images, etc.
// (that stays incus-control's concern). Restore (Phase 4) needed real
// instance-lifecycle methods, since restoring "in place" means deleting the
// existing instance before import can even start — see restoreBackup.js.
// Takes an already envelope-resolved `call` so this file is pure
// request-shaping, independently testable with a fake `call`.
export function makeIncusClient({ call }) {
  return {
    testConnection: () => call('GET', '/1.0'),
    listInstances: () => call('GET', '/1.0/instances?recursion=1'),
    createBackup: (name, spec) => call('POST', `/1.0/instances/${enc(name)}/backups`, spec),
    listBackups: (name) => call('GET', `/1.0/instances/${enc(name)}/backups?recursion=1`),
    getBackup: (name, backup) => call('GET', `/1.0/instances/${enc(name)}/backups/${enc(backup)}`),
    deleteBackup: (name, backup) => call('DELETE', `/1.0/instances/${enc(name)}/backups/${enc(backup)}`),
    getInstance: (name) => call('GET', `/1.0/instances/${enc(name)}`),
    // Snapshots (Phase 11): fast, on-source checkpoints, distinct from the
    // export-based backups above — no storageTarget upload/download involved.
    createSnapshot: (name, spec) => call('POST', `/1.0/instances/${enc(name)}/snapshots`, spec),
    listSnapshots: (name) => call('GET', `/1.0/instances/${enc(name)}/snapshots?recursion=1`),
    deleteSnapshot: (name, snapshot) => call('DELETE', `/1.0/instances/${enc(name)}/snapshots/${enc(snapshot)}`),
    // Incus restores a snapshot in place via a PUT to the instance itself —
    // unlike restoreFromBackup below, this never needs to delete/recreate the
    // instance first.
    restoreSnapshot: (name, snapshot) => call('PUT', `/1.0/instances/${enc(name)}`, { restore: snapshot }),
    // force:true mirrors incus-control's own proven instanceAction shape — a
    // stop that's already-stopped is not an error worth failing restore over
    // (restoreBackup.js treats this call as best-effort regardless).
    stopInstance: (name) => call('PUT', `/1.0/instances/${enc(name)}/state`, { action: 'stop', timeout: 30, force: true }),
    deleteInstance: (name) => call('DELETE', `/1.0/instances/${enc(name)}`),
    // Incus API: POST /1.0/instances, octet-stream body, X-Incus-name header
    // overrides whatever name is embedded in the backup's own index.yaml —
    // Anvilonix always names the target explicitly rather than trusting that.
    restoreFromBackup: (name, stream, { target } = {}) => {
      const query = target ? `?target=${enc(target)}` : '';
      return call('POST', `/1.0/instances${query}`, undefined, undefined, { stream, contentType: 'application/octet-stream', headers: { 'X-Incus-name': name } });
    },
  };
}

// Real factory: composes the pinned mTLS transport + envelope interpretation +
// the friendly method map above. This is what routes/backups.js uses in
// production; tests inject makeIncusClient({call: fake}) directly instead.
export function createIncusClientFactory() {
  return ({ apiUrl, fingerprint, clientCert, clientKey }) => {
    const request = createHttpsTransport({ apiUrl, fingerprint, clientCert, clientKey });
    const call = createIncusCall({ request });
    return makeIncusClient({ call });
  };
}
