import { createCephHttpsTransport } from './cephTransport.js';
import { createCephClient } from './cephClient.js';

// Builds a Ceph client for a given server registry entry. Unlike Incus's
// makeClientFactory, there's no shared credential file to load — each
// server carries its own Ceph URL/fingerprint/API user/key directly.
export function makeCephClientFactory() {
  return function cephClientFor(server) {
    const request = createCephHttpsTransport({
      url: server.cephUrl,
      fingerprint: server.cephFingerprint,
      apiUser: server.cephApiUser,
      apiKey: server.cephApiKey,
    });
    return createCephClient({ request });
  };
}
