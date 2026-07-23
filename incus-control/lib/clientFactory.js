import { readFile } from 'node:fs/promises';
import { createIncusClient } from './incusClient.js';
import { createHttpsTransport } from './incusTransport.js';

// Builds the real transport-backed client for a registry entry, reading the shared
// mTLS client cert/key from the paths in config. Cert bytes are cached per process.
export function makeClientFactory({ getConfig }) {
  let creds; // { cert, key }
  async function loadCreds() {
    if (creds) return creds;
    const cfg = await getConfig();
    const [cert, key] = await Promise.all([
      readFile(cfg.incus.clientCertPath),
      readFile(cfg.incus.clientKeyPath),
    ]);
    creds = { cert, key };
    return creds;
  }
  return async function clientFor(server) {
    const { cert, key } = await loadCreds();
    const request = createHttpsTransport({
      apiUrl: server.apiUrl,
      fingerprint: server.fingerprint,
      clientCert: cert,
      clientKey: key,
    });
    return createIncusClient({ request });
  };
}
