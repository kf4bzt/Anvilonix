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

// Applied to every response, errors included. The page carries no inline script
// or style, so the policy needs neither 'unsafe-inline' nor per-build hashes.
const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'x-frame-options': 'DENY',
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
};

function send(res, status, body, headers) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, { 'content-length': payload.length, ...SECURITY_HEADERS, ...headers });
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

// Weak ETag from the file identity: stable in the read-only image, and cheap.
function etagFor(info) {
  return `W/"${info.size.toString(16)}-${Math.floor(info.mtimeMs).toString(16)}"`;
}

// If-None-Match is a comma-separated list of weak or strong tags; `*` matches.
function etagMatches(header, etag) {
  if (!header) return false;
  if (header.trim() === '*') return true;
  const bare = tag => tag.trim().replace(/^W\//, '');
  return header.split(',').some(tag => bare(tag) === bare(etag));
}

// Code ships as one image, so markup, CSS and JS all revalidate (cheap: every
// response carries an ETag). Only binary assets are allowed to sit in the cache.
function cacheControlFor(target, publicDir, ext) {
  if (target === join(publicDir, 'build-info.json')) return 'no-store';
  if (['.html', '.css', '.js', '.json'].includes(ext)) return 'no-cache';
  return 'public, max-age=3600';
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
      let info = await stat(target);
      if (info.isDirectory()) {
        target = join(target, 'index.html');
        info = await stat(target);
      }
      const ext = extname(target).toLowerCase();
      const etag = etagFor(info);
      const validators = {
        etag,
        'last-modified': info.mtime.toUTCString(),
        'cache-control': cacheControlFor(target, publicDir, ext),
      };
      if (etagMatches(req.headers['if-none-match'], etag)) {
        res.writeHead(304, { ...SECURITY_HEADERS, ...validators });
        return res.end();
      }
      const data = await readFile(target);
      return send(res, 200, data, {
        'content-type': MIME[ext] || 'application/octet-stream',
        ...validators,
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
