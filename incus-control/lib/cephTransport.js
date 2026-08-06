import https from 'node:https';
import { URL } from 'node:url';
import { normalizeFingerprint } from './incusTransport.js';

// Ceph mgr restful-module transport: fingerprint-pinned TLS (same model as
// lib/incusTransport.js, since the restful module's default cert is
// self-signed too), authenticated via HTTP Basic using an API key created
// with `ceph restful create-key <user>` — no client cert needed, unlike Incus.
export function createCephHttpsTransport({ url, fingerprint, apiUser, apiKey }) {
  const base = new URL(url);
  const want = normalizeFingerprint(fingerprint);
  const auth = Buffer.from(`${apiUser}:${apiKey}`).toString('base64');
  return function request({ method, path }) {
    return new Promise((resolve, reject) => {
      const req = https.request({
        protocol: base.protocol,
        hostname: base.hostname,
        port: base.port || 8003,
        path,
        method,
        rejectUnauthorized: false, // self-signed; pinned below
        agent: false, // fresh connection per request, matches incusTransport.js's fingerprint-read requirement
        headers: {
          authorization: `Basic ${auth}`,
          accept: 'application/json',
        },
      }, (res) => {
        const peer = res.socket.getPeerCertificate();
        const got = normalizeFingerprint(peer && peer.fingerprint256);
        if (!want || got !== want) {
          res.destroy();
          const e = new Error('Ceph endpoint certificate fingerprint mismatch — check the pinned fingerprint for this server');
          e.statusCode = 502; e.expose = true;
          return reject(e);
        }
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('end', () => {
          let json;
          try { json = raw ? JSON.parse(raw) : {}; } catch { json = {}; }
          resolve({ statusCode: res.statusCode, json });
        });
      });
      req.on('error', (err) => {
        err.statusCode = 502; err.expose = true;
        err.message = `cannot reach Ceph endpoint: ${err.message}`;
        reject(err);
      });
      req.end();
    });
  };
}
