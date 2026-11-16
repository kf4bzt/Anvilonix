import https from 'node:https';
import tls from 'node:tls';
import { URL } from 'node:url';

export function normalizeFingerprint(fp) {
  return String(fp || '').replace(/[\s:]/g, '').toLowerCase();
}

// Do not hand a socket to HTTP until its TLS identity is verified.
export function createPinnedAgent(fingerprint) {
  const want = normalizeFingerprint(fingerprint);
  const agent = new https.Agent({ keepAlive: false });
  agent.createConnection = (options, callback) => {
    let completed = false;
    const socket = tls.connect({ ...options, rejectUnauthorized: false });
    const finish = (error) => {
      if (completed) return;
      completed = true;
      clearTimeout(handshakeTimer);
      if (error) {
        error.statusCode = 502; error.expose = true;
        socket.destroy();
        callback(error);
      } else callback(null, socket);
    };
    const handshakeTimer = setTimeout(() => finish(new Error('TLS handshake timed out')), 15000);
    handshakeTimer.unref?.();
    socket.once('error', finish);
    socket.once('secureConnect', () => {
      const got = normalizeFingerprint(socket.getPeerCertificate()?.fingerprint256);
      finish(!want || got !== want ? new Error('server certificate fingerprint mismatch — check the pinned fingerprint for this server') : null);
    });
    // Returning a socket here would let HTTP send before verification completes.
    return undefined;
  };
  return agent;
}

// Read a server's current TLS certificate fingerprint WITHOUT pinning — used to re-learn
// the fingerprint after an admin-initiated operation rotates the cert (e.g. enabling
// clustering). This deliberately bypasses the pin, so it must only be reached from
// admin-triggered flows; callers persist the result as the new pinned fingerprint.
export function fetchServerFingerprint({ apiUrl, clientCert, clientKey }) {
  const base = new URL(apiUrl);
  return new Promise((resolve, reject) => {
    const req = https.request({
      protocol: base.protocol, hostname: base.hostname, port: base.port || 8443,
      path: '/1.0', method: 'GET', cert: clientCert, key: clientKey,
      rejectUnauthorized: false, agent: false,
    }, (res) => {
      const peer = res.socket.getPeerCertificate();
      const fp = normalizeFingerprint(peer && peer.fingerprint256);
      res.destroy();
      if (fp) return resolve(fp);
      const e = new Error('could not read the server certificate'); e.statusCode = 502; e.expose = true;
      reject(e);
    });
    req.on('error', (err) => { err.statusCode = 502; err.expose = true; err.message = `cannot reach server: ${err.message}`; reject(err); });
    req.setTimeout(8000, () => req.destroy(new Error('timed out reading server certificate')));
    req.end();
  });
}

// Open a pinned HTTPS GET and resolve with the raw response STREAM (not buffered),
// for large binary downloads like backup exports. Verifies the cert fingerprint
// before resolving; the caller pipes the stream to its own response.
export function openPinnedStream({ apiUrl, fingerprint, clientCert, clientKey, path }) {
  const base = new URL(apiUrl);
  const want = normalizeFingerprint(fingerprint);
  return new Promise((resolve, reject) => {
    const req = https.request({
      protocol: base.protocol, hostname: base.hostname, port: base.port || 8443,
      path, method: 'GET', cert: clientCert, key: clientKey,
      rejectUnauthorized: false, agent: createPinnedAgent(want),
    }, (res) => {
      const peer = res.socket.getPeerCertificate();
      const got = normalizeFingerprint(peer && peer.fingerprint256);
      if (!want || got !== want) {
        res.destroy();
        const e = new Error('server certificate fingerprint mismatch'); e.statusCode = 502; e.expose = true;
        return reject(e);
      }
      if (res.statusCode >= 400) {
        res.destroy();
        const e = new Error(`incus error ${res.statusCode}`); e.statusCode = 502; e.expose = true;
        return reject(e);
      }
      resolve(res);
    });
    req.on('error', (err) => { err.statusCode = 502; err.expose = true; err.message = `cannot reach Incus server: ${err.message}`; reject(err); });
    req.setTimeout(600000, () => req.destroy(new Error('backup export timed out')));
    req.end();
  });
}

// Returns a transport: ({ method, path, body, headerTimeoutMs?, totalTimeoutMs? })
// -> Promise<{ statusCode, json }>. Passing null for either per-request deadline disables it.
// Server cert is self-signed, so TLS chain validation is disabled and the peer cert
// is instead pinned by SHA-256 fingerprint before any response body is trusted.
export function createHttpsTransport({
  apiUrl,
  fingerprint,
  clientCert,
  clientKey,
  headerTimeoutMs = 8000,
  totalTimeoutMs = 30000,
}) {
  const base = new URL(apiUrl);
  const want = normalizeFingerprint(fingerprint);
  return function request({
    method,
    path,
    body,
    ifMatch,
    headerTimeoutMs: requestHeaderTimeoutMs = headerTimeoutMs,
    totalTimeoutMs: requestTotalTimeoutMs = totalTimeoutMs,
  }) {
    return new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      let req;
      let settled = false;
      let headerDeadlineActive = true;
      let headerTimer;
      let totalTimer;

      const cleanup = () => {
        headerDeadlineActive = false;
        if (headerTimer) clearTimeout(headerTimer);
        if (totalTimer) clearTimeout(totalTimer);
        headerTimer = undefined;
        totalTimer = undefined;
      };
      const settle = (settler, value) => {
        if (settled) return false;
        settled = true;
        cleanup();
        settler(value);
        return true;
      };
      const failRequest = (err) => {
        if (settled) return;
        err.statusCode = 502; err.expose = true;
        err.message = `cannot reach Incus server: ${err.message}`;
        settle(reject, err);
      };
      const failTimeout = (message) => {
        if (settled) return;
        const err = new Error(message);
        err.statusCode = 502; err.expose = true;
        settle(reject, err);
        req?.destroy(err);
      };

      if (requestHeaderTimeoutMs !== null) {
        headerTimer = setTimeout(() => {
          if (!headerDeadlineActive) return;
          headerDeadlineActive = false;
          failTimeout('upstream Incus request timed out before response headers');
        }, requestHeaderTimeoutMs);
      }
      if (requestTotalTimeoutMs !== null) {
        totalTimer = setTimeout(() => {
          failTimeout('upstream Incus request timed out before completion');
        }, requestTotalTimeoutMs);
      }

      try {
        req = https.request({
          protocol: base.protocol,
          hostname: base.hostname,
          port: base.port || 8443,
          path,
          method,
          cert: clientCert,
          key: clientKey,
          rejectUnauthorized: false, // self-signed; pinned below
          // Verify the pin before handing the connection to HTTP; no pooling.
          agent: createPinnedAgent(want),
          headers: {
            'content-type': 'application/json',
            ...(ifMatch ? { 'if-match': ifMatch } : {}),
            ...(data ? { 'content-length': Buffer.byteLength(data) } : {}),
          },
        }, (res) => {
          if (settled) {
            res.destroy();
            return;
          }
          headerDeadlineActive = false;
          if (headerTimer) clearTimeout(headerTimer);
          headerTimer = undefined;
          const peer = res.socket.getPeerCertificate();
          const got = normalizeFingerprint(peer && peer.fingerprint256);
          if (!want || got !== want) {
            res.destroy();
            const e = new Error('server certificate fingerprint mismatch — check the pinned fingerprint for this server');
            e.statusCode = 502; e.expose = true;
            settle(reject, e);
            return;
          }
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { raw += c; });
          res.on('error', failRequest);
          res.on('end', () => {
            let json;
            try { json = raw ? JSON.parse(raw) : {}; } catch { json = {}; }
            settle(resolve, { statusCode: res.statusCode, json, raw, headers: res.headers });
          });
        });
        req.on('error', failRequest);
        if (data) req.write(data);
        req.end();
      } catch (err) {
        failRequest(err);
      }
    });
  };
}
