import { createHttpsTransport, createIncusCall } from './incusTransport.js';

const enc = encodeURIComponent;

// Backups-only client — trimmed from incus-control's much larger incusClient.js,
// which also covers instance lifecycle, networks, storage pools, images, etc.
// (that stays incus-control's concern). Takes an already envelope-resolved `call`
// so this file is pure request-shaping, independently testable with a fake `call`.
export function makeIncusClient({ call }) {
  return {
    testConnection: () => call('GET', '/1.0'),
    listInstances: () => call('GET', '/1.0/instances?recursion=1'),
    createBackup: (name, spec) => call('POST', `/1.0/instances/${enc(name)}/backups`, spec),
    listBackups: (name) => call('GET', `/1.0/instances/${enc(name)}/backups?recursion=1`),
    getBackup: (name, backup) => call('GET', `/1.0/instances/${enc(name)}/backups/${enc(backup)}`),
    deleteBackup: (name, backup) => call('DELETE', `/1.0/instances/${enc(name)}/backups/${enc(backup)}`),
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
