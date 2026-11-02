import https from 'node:https';
import { URL } from 'node:url';

export function normalizeFingerprint(fp) {
  return String(fp || '').replace(/[\s:]/g, '').toLowerCase();
}

// Read a server's current TLS certificate fingerprint WITHOUT pinning — used when
// registering a new source, before any fingerprint has been pinned yet. Callers
// persist the result as the source's pinned fingerprint from then on.
export function fetchServerFingerprint({ apiUrl, clientCert, clientKey }) {
  const base = new URL(apiUrl);
  return new Promise((resolve, reject) => {
    const req = https.request({
      protocol: base.protocol, hostname: base.hostname, port: base.port || 8443,
      path: '/1.0', method: 'GET', cert: clientCert, key: clientKey,
      rejectUnauthorized: false, agent: false,
    }, (res) => {
      req.setTimeout(600000);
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
// for large binary transfers like backup exports. Verifies the cert fingerprint
// before resolving; the caller pipes the stream onward.
export function openPinnedStream({ apiUrl, fingerprint, clientCert, clientKey, path, method="GET", body, accept, signal, preparationTimeoutMs=600000 }) {
  const base = new URL(apiUrl);
  const want = normalizeFingerprint(fingerprint);
  return new Promise((resolve, reject) => {
    const req = https.request({
      protocol: base.protocol, hostname: base.hostname, port: base.port || 8443,
      path, method, signal, cert: clientCert, key: clientKey,
      ...(body?{headers:{'content-type':'application/json',accept:accept||'application/octet-stream','content-length':Buffer.byteLength(JSON.stringify(body))}}:{}),
      rejectUnauthorized: false, agent: false,
    }, (res) => {
      const peer = res.socket.getPeerCertificate();
      const got = normalizeFingerprint(peer && peer.fingerprint256);
      if (!want || got !== want) {
        res.destroy();
        const e = new Error('server certificate fingerprint mismatch'); e.statusCode = 502; e.expose = true;
        return reject(e);
      }
      if (res.statusCode !== 200) {
        res.destroy();
        const e = new Error(`incus error ${res.statusCode}`); e.statusCode = 502; e.expose = true;
        return reject(e);
      }
      resolve(res);
    });
    req.on('error', (err) => { err.statusCode = 502; err.expose = true; err.message = `cannot reach Incus server: ${err.message}`; reject(err); });
    req.setTimeout(preparationTimeoutMs, () => req.destroy(new Error('backup export timed out')));
    req.end(body?JSON.stringify(body):undefined);
  });
}

// Returns a transport: ({ method, path, body, stream?, headers?, contentType?,
// headerTimeoutMs?, totalTimeoutMs? }) -> Promise<{ statusCode, json, raw, headers }>.
// Server cert is self-signed, so TLS chain validation is disabled and the peer
// cert is pinned by SHA-256 fingerprint before any response body is trusted.
// `stream` (a raw octet-stream upload, e.g. a backup import) and `body` (JSON)
// are mutually exclusive — when `stream` is given it's piped as the request
// body verbatim instead of JSON-encoding `body`.
export function createHttpsTransport({ apiUrl, fingerprint, clientCert, clientKey, headerTimeoutMs = 8000, totalTimeoutMs = 30000 }) {
  const base = new URL(apiUrl);
  const want = normalizeFingerprint(fingerprint);
  return function request({ method, path, body, stream, headers: extraHeaders, contentType, headerTimeoutMs: requestHeaderTimeoutMs = headerTimeoutMs, totalTimeoutMs: requestTotalTimeoutMs = totalTimeoutMs }) {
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
        totalTimer = setTimeout(() => { failTimeout('upstream Incus request timed out before completion'); }, requestTotalTimeoutMs);
      }

      try {
        req = https.request({
          protocol: base.protocol, hostname: base.hostname, port: base.port || 8443,
          path, method, cert: clientCert, key: clientKey,
          rejectUnauthorized: false, // self-signed; pinned below
          // Fresh connection per request: on a reused keep-alive socket Node's
          // getPeerCertificate() returns an empty object, which would break the
          // fingerprint pin below. Low request volume makes no-pooling a non-issue.
          agent: false,
          headers: {
            'content-type': contentType || 'application/json',
            ...(data ? { 'content-length': Buffer.byteLength(data) } : {}),
            ...extraHeaders,
          },
        }, (res) => {
          if (settled) { res.destroy(); return; }
          headerDeadlineActive = false;
          if (headerTimer) clearTimeout(headerTimer);
          headerTimer = undefined;
          const peer = res.socket.getPeerCertificate();
          const got = normalizeFingerprint(peer && peer.fingerprint256);
          if (!want || got !== want) {
            res.destroy();
            const e = new Error('server certificate fingerprint mismatch — check the pinned fingerprint for this source');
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
        if (stream) { stream.on('error', failRequest); stream.pipe(req); }
        else { if (data) req.write(data); req.end(); }
      } catch (err) {
        failRequest(err);
      }
    });
  };
}

// Wraps a raw transport `request()` with Incus's REST envelope interpretation
// ({ type: 'sync'|'async'|'error', metadata, operation, error, error_code }) and
// async-operation polling — extracted from incus-control's inline `call` closure
// so it can be composed independently and tested with a fake `request`.
export function createIncusCall({ request }) {
  const operationWaitDeadlines = { headerTimeoutMs: null, totalTimeoutMs: null };
  const createDeadlines = { headerTimeoutMs: 60_000, totalTimeoutMs: 65_000 };

  return async function call(method, path, body, deadlines = method === 'POST' ? createDeadlines : undefined, extra = {}) {
    const {returnETag,...requestExtra}=extra;
    const { statusCode, json, headers } = await request({ method, path, body, ...requestExtra, ...deadlines });
    if (json.type === 'error') {
      const e = new Error(json.error || `incus error ${statusCode}`);
      e.statusCode = json.error_code || statusCode || 500;
      e.expose = true; // Incus's own error text is safe and useful to surface
      throw e;
    }
    if (json.type === 'async' && json.operation) {
      const wait = await request({ method: 'GET', path: `${json.operation}/wait`, ...(extra.waitTimeoutMs ? {headerTimeoutMs:extra.waitTimeoutMs,totalTimeoutMs:extra.waitTimeoutMs+5000} : operationWaitDeadlines) });
      const op = (wait.json && wait.json.metadata) || {};
      if (op.err || (op.status_code && op.status_code >= 400)) {
        // Incus operation status codes: 200 Success, 400 Failure, 401 Cancelled.
        const e = new Error(op.err || (op.status_code === 401 ? 'operation was cancelled (a duplicate or superseded request)' : `operation failed (${op.status_code})`));
        e.statusCode = 502;
        e.expose = true;
        throw e;
      }
      return op;
    }
    return returnETag?{metadata:json.metadata,etag:headers?.etag}:json.metadata;
  };
}
