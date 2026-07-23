import { readFile } from 'node:fs/promises';

// Shared mTLS client cert/key loader (cached per process).
export function makeCredsLoader({ getConfig }) {
  let creds;
  return async function loadCreds() {
    if (creds) return creds;
    const cfg = await getConfig();
    const [cert, key] = await Promise.all([
      readFile(cfg.incus.clientCertPath),
      readFile(cfg.incus.clientKeyPath),
    ]);
    creds = { cert, key };
    return creds;
  };
}
