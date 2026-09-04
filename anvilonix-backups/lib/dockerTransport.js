import https from 'node:https';

// Docker's own TLS convention (dockerd --tlsverify/--tlscacert/--tlscert/
// --tlskey) is proper CA verification, not fingerprint pinning the way
// Incus's typically self-signed servers need — rejectUnauthorized stays
// true, validated against the source's own trusted CA cert.
//
// Returns request({method, path, body?, stream?, query?, headers?, contentType?,
// responseStream?}). By default the response is buffered and JSON-parsed
// (Docker's normal JSON-in/JSON-out shape); pass responseStream:true for a
// binary endpoint (archive export, image export) to get the raw response
// stream back instead — explicit, not content-type-sniffed, so it's never
// ambiguous which path a given call takes.
export function createHttpsTransport({ host, port = 2376, ca, clientCert, clientKey }) {
  return function request({ method, path, body, stream, query, headers: extraHeaders, contentType, responseStream }) {
    return new Promise((resolve, reject) => {
      const qs = query ? `?${new URLSearchParams(query)}` : '';
      const data = body ? JSON.stringify(body) : null;
      let req;
      try {
        req = https.request({
          host, port, path: `${path}${qs}`, method,
          ca, cert: clientCert, key: clientKey, rejectUnauthorized: true,
          headers: {
            'content-type': contentType || 'application/json',
            ...(data ? { 'content-length': Buffer.byteLength(data) } : {}),
            ...extraHeaders,
          },
        }, (res) => {
          if (responseStream) { resolve({ statusCode: res.statusCode, stream: res }); return; }
          let raw = '';
          res.setEncoding('utf8');
          res.on('data', (c) => { raw += c; });
          res.on('error', (err) => { err.statusCode = 502; err.expose = true; reject(err); });
          res.on('end', () => {
            let json;
            try { json = raw ? JSON.parse(raw) : {}; } catch { json = {}; }
            resolve({ statusCode: res.statusCode, json, raw });
          });
        });
        req.on('error', (err) => { err.statusCode = 502; err.expose = true; err.message = `cannot reach Docker host: ${err.message}`; reject(err); });
        if (stream) { stream.on('error', reject); stream.pipe(req); }
        else { if (data) req.write(data); req.end(); }
      } catch (err) {
        reject(err);
      }
    });
  };
}

// Docker's REST API has no async-operation envelope the way Incus does —
// plain synchronous responses (204/304/201 + body), errors are a flat
// {message: "..."} body. Just status-code interpretation, no operation
// polling to port here.
export function createDockerCall({ request }) {
  return async function call(method, path, body, extra = {}) {
    const { statusCode, json } = await request({ method, path, body, ...extra });
    if (statusCode >= 400) {
      const e = new Error((json && json.message) || `docker error ${statusCode}`);
      e.statusCode = statusCode;
      e.expose = true; // Docker's own error text is safe and useful to surface
      throw e;
    }
    return json;
  };
}
