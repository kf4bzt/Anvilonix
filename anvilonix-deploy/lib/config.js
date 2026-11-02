import { readFile } from 'node:fs/promises';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

export async function loadConfig(path) {
  const resolved = path || process.env.CONFIG_PATH || join(__dirname, '..', 'config.json');
  let raw;
  try { raw = await readFile(resolved, 'utf8'); }
  catch { raw = '{}'; }
  const cfg = JSON.parse(raw);
  cfg.host = process.env.HOST || cfg.host || '0.0.0.0';
  cfg.port = Number(process.env.PORT || cfg.port) || 8082;
  cfg.sessionSecret = process.env.SESSION_SECRET || cfg.sessionSecret || '';
  cfg.incusControl = cfg.incusControl || {};
  cfg.incusControl.url = process.env.INCUS_CONTROL_URL || cfg.incusControl.url || '';
  cfg.incusControl.token = process.env.INCUS_CONTROL_TOKEN || cfg.incusControl.token || '';
  cfg.incusControl.username = process.env.INCUS_CONTROL_USERNAME || cfg.incusControl.username || '';
  cfg.incusControl.password = process.env.INCUS_CONTROL_PASSWORD || cfg.incusControl.password || '';
  cfg.cookieSecure = process.env.COOKIE_SECURE === undefined ? cfg.cookieSecure === true : process.env.COOKIE_SECURE === 'true';
  const proxy = process.env.TRUST_PROXY ?? cfg.trustProxy ?? 0;
  if (!/^(?:[0-9]|10)$/.test(String(proxy))) throw new Error('TRUST_PROXY must be an explicit hop count from 0 to 10');
  cfg.trustProxy = Number(proxy);
  cfg.trustedProxyCidrs = process.env.TRUSTED_PROXY_CIDRS === undefined ? (cfg.trustedProxyCidrs || []) : process.env.TRUSTED_PROXY_CIDRS.split(',').map(v=>v.trim()).filter(Boolean);
  if (process.env.NODE_ENV === 'production') {
    if (cfg.sessionSecret.length < 32) throw new Error('Production requires SESSION_SECRET with at least 32 characters');
    if (cfg.incusControl.url) {
      let url;
      try { url = new URL(cfg.incusControl.url); } catch { throw new Error('INCUS_CONTROL_URL must be a valid HTTP(S) base URL'); }
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('INCUS_CONTROL_URL must be an HTTP(S) base URL without credentials, query or fragment');
    }
  }
  return cfg;
}