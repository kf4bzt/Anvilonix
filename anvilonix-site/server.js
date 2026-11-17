// Anvilonix Site — a zero-dependency static file server.
//
// Serves the self-contained overview page in ./public. It has no data store, no
// sessions, and no credentials: it only reads files shipped in the image. Kept
// deliberately small so it stays easy to audit and can run read-only and
// non-root (UID 10001) like the rest of the suite.
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { dirname, extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = process.env.PUBLIC_DIR || join(__dirname, 'public');
const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

function send(res, status, body, headers) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, { 'content-length': payload.length, ...headers });
  res.end(res.req && res.req.method === 'HEAD' ? undefined : payload);
}

// Map a request path to a file inside PUBLIC_DIR, refusing anything that would
// escape it. Returns null when the path is not addressable.
function resolveFile(urlPath, publicDir = PUBLIC_DIR) {
  let pathname;
  try {
    pathname = decodeURIComponent(String(urlPath).split('?')[0]);
  } catch {
    return null;
  }
  if (pathname === '/') pathname = '/index.html';
  const safe = normalize(pathname).replace(/^([/\\]|\.\.)+/, '');
  const full = join(publicDir, safe);
  if (full !== publicDir && !full.startsWith(publicDir + sep)) return null;
  return full;
}

export function createHandler({ publicDir = PUBLIC_DIR } = {}) {
  return async function handler(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(res, 405, 'Method Not Allowed', {
        'content-type': 'text/plain; charset=utf-8',
        allow: 'GET, HEAD',
      });
    }
    if (req.url === '/healthz') {
      return send(res, 200, JSON.stringify({ ok: true, app: 'anvilonix-site' }), {
        'content-type': 'application/json; charset=utf-8',
        'cache-control': 'no-store',
      });
    }

    const full = resolveFile(req.url, publicDir);
    if (!full) return send(res, 403, 'Forbidden', { 'content-type': 'text/plain; charset=utf-8' });

    try {
      let target = full;
      const info = await stat(target);
      if (info.isDirectory()) target = join(target, 'index.html');
      const data = await readFile(target);
      const ext = extname(target).toLowerCase();
      return send(res, 200, data, {
        'content-type': MIME[ext] || 'application/octet-stream',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        'cache-control': target === join(publicDir, 'build-info.json') ? 'no-store' : ext === '.html' ? 'no-cache' : 'public, max-age=3600',
      });
    } catch {
      return send(res, 404, 'Not Found', { 'content-type': 'text/plain; charset=utf-8' });
    }
  };
}

// Only start listening when run directly (not when imported by tests).
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  createServer(createHandler()).listen(PORT, HOST, () => {
    console.log(`anvilonix-site listening on ${HOST}:${PORT}`);
  });
}
