import https from 'node:https';
import { URL } from 'node:url';

export function normalizeFingerprint(fp) {
  return String(fp || '').replace(/[\s:]/g, '').toLowerCase();
}

// Returns a transport: ({ method, path, body }) -> Promise<{ statusCode, json }>.
// Server cert is self-signed, so TLS chain validation is disabled and the peer cert
// is instead pinned by SHA-256 fingerprint before any response body is trusted.
export function createHttpsTransport({ apiUrl, fingerprint, clientCert, clientKey }) {
  const base = new URL(apiUrl);
  const want = normalizeFingerprint(fingerprint);
  return function request({ method, path, body }) {
    return new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      const req = https.request({
        protocol: base.protocol,
        hostname: base.hostname,
        port: base.port || 8443,
        path,
        method,
        cert: clientCert,
        key: clientKey,
        rejectUnauthorized: false, // self-signed; pinned below
        // Fresh connection per request: on a reused keep-alive socket Node's
        // getPeerCertificate() returns an empty object, which would break the
        // fingerprint pin below. Low request volume makes no-pooling a non-issue.
        agent: false,
        headers: {
          'content-type': 'application/json',
          ...(data ? { 'content-length': Buffer.byteLength(data) } : {}),
        },
      }, (res) => {
        const peer = res.socket.getPeerCertificate();
        const got = normalizeFingerprint(peer && peer.fingerprint256);
        if (!want || got !== want) {
          res.destroy();
          const e = new Error('server certificate fingerprint mismatch — check the pinned fingerprint for this server');
          e.statusCode = 502; e.expose = true;
          return reject(e);
        }
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let json;
          try { json = raw ? JSON.parse(raw) : {}; } catch { json = {}; }
          resolve({ statusCode: res.statusCode, json, raw, headers: res.headers });
        });
      });
      req.on('error', (err) => {
        err.statusCode = 502; err.expose = true;
        err.message = `cannot reach Incus server: ${err.message}`;
        reject(err);
      });
      if (data) req.write(data);
      req.end();
    });
  };
}
