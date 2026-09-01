// Pure helpers for editing an instance's config: curated limits + description + an
// advanced key/value table. No I/O — consumed by routes/instances.js, unit-tested here.
import { isValidPoolSize, parsePoolSizeBytes } from './storagePoolForm.js';

export const CURATED_KEYS = ['limits.cpu', 'limits.memory'];
export const PROTECTED_PREFIXES = ['volatile.', 'image.'];
// Separate from CURATED_KEYS deliberately: both are rejected from the advanced table and
// preserved by mergeConfig's reconciliation loop below, but only CURATED_KEYS feeds
// restartRequired() — cloud-init runs exactly once, on an instance's first boot, so a
// restart never applies a changed cloud-init value the way it applies a changed CPU/memory
// limit. Folding these into CURATED_KEYS would make restartRequired() lie about that.
export const CLOUD_INIT_KEYS = ['cloud-init.user-data', 'cloud-init.vendor-data', 'cloud-init.network-config'];
// Maps the editor's body field names to their Incus config keys.
const CLOUD_INIT_FIELD_MAP = {
  cloudInitUserData: 'cloud-init.user-data',
  cloudInitVendorData: 'cloud-init.vendor-data',
  cloudInitNetworkConfig: 'cloud-init.network-config',
};

const KEY_RE = /^[a-z0-9]([a-z0-9._-]*)$/;
const MEMORY_RE = /^(\d+|\d+(\.\d+)?(%|[KMGTP]i?B|B))$/;
const CPU_RE = /^\d+([,-]\d+)*$/;
// A memory limit below this is never a legitimate container/VM configuration — it exists to
// catch unit-confusion typos (e.g. "1B" meant as "1GiB") before they reach Incus, which applies
// the raw value with no sanity check of its own (the mechanism of a real live OOM-kill incident).
// Comfortably below anything anyone would configure on purpose; no upper bound is added — any
// fixed ceiling would eventually be wrong for some real host, which is exactly the host-relative
// check this deliberately leaves out.
const MIN_MEMORY_BYTES = 16 * 1024 * 1024; // 16 MiB

function isProtected(key) {
  return PROTECTED_PREFIXES.some((p) => key.startsWith(p));
}
// A bare CPU count of exactly 0 requests zero cores, never a functioning limit — distinct from
// a CPU set (dash range or comma list), which is non-empty by construction of its own syntax.
function isZeroCpuCount(str) {
  return /^\d+$/.test(str) && Number(str) === 0;
}
function fail(message) {
  const e = new Error(message);
  e.statusCode = 400; e.expose = true;
  return e;
}

// Validate + normalize the editor's intent. Throws a 400-shaped Error on bad input.
export function validateConfigEdit(body = {}) {
  const intent = {};

  if ('description' in body) {
    const d = body.description;
    if (typeof d !== 'string') throw fail('description must be a string');
    if (d.length > 255) throw fail('description must be 255 characters or fewer');
    intent.description = d;
  }

  const cpu = body.cpu;
  if (cpu != null && cpu !== '') {
    const cpuStr = String(cpu);
    if (!CPU_RE.test(cpuStr)) throw fail('CPU limit must be a whole number of cores or an Incus CPU set (e.g. 2, 0-3, or 2,4)');
    if (isZeroCpuCount(cpuStr)) throw fail('CPU limit must be a whole number of cores or an Incus CPU set (e.g. 2, 0-3, or 2,4)');
    intent.cpu = cpuStr;
  } else intent.cpu = '';

  const memory = body.memory;
  if (memory != null && memory !== '') {
    const memStr = String(memory);
    if (!MEMORY_RE.test(memStr)) throw fail('Memory limit must be a byte count or a size like 512MiB, 2GiB, or 50%');
    // A percentage is inherently host-relative and can't be checked against a fixed byte
    // floor — deliberately bypassed, not merely coincidental (parsePoolSizeBytes has no `%`
    // case at all, so this check is explicit rather than relying on a null fallthrough).
    if (!memStr.endsWith('%')) {
      const bytes = parsePoolSizeBytes(memStr);
      if (bytes != null && bytes < MIN_MEMORY_BYTES) throw fail('Memory limit is too small — must be at least 16MiB (or a percentage, e.g. 50%)');
    }
    intent.memory = memStr;
  } else intent.memory = '';

  // Cloud-init values are free-form YAML — not validated against a schema (no YAML parser
  // in this app, and a false-positive rejection of valid-but-unusual YAML would be worse
  // than accepting something malformed that Incus/cloud-init itself will report on boot).
  // Just typed as strings and passed through.
  for (const field of Object.keys(CLOUD_INIT_FIELD_MAP)) {
    const v = body[field];
    if (v != null && v !== '') {
      if (typeof v !== 'string') throw fail(`${field} must be a string`);
      intent[field] = v;
    } else intent[field] = '';
  }

  const config = {};
  const raw = body.config;
  if (raw != null) {
    if (typeof raw !== 'object' || Array.isArray(raw)) throw fail('config must be an object of key/value strings');
    for (const [k, v] of Object.entries(raw)) {
      if (!KEY_RE.test(k)) throw fail(`invalid config key: ${k}`);
      if (CURATED_KEYS.includes(k)) throw fail(`use the CPU/Memory fields for ${k}, not the advanced table`);
      if (CLOUD_INIT_KEYS.includes(k)) throw fail(`use the Cloud-init fields for ${k}, not the advanced table`);
      if (isProtected(k)) throw fail(`config key ${k} is managed by Incus and cannot be edited here`);
      config[k] = String(v);
    }
  }
  intent.config = config;
  return intent;
}

// Reconcile the intent onto the instance's live config. Protected keys are preserved;
// the advanced table is the desired end-state of the editable (non-curated, non-protected) keys.
export function mergeConfig(currentConfig = {}, intent = {}) {
  const next = { ...currentConfig };

  if (intent.cpu) next['limits.cpu'] = intent.cpu; else delete next['limits.cpu'];
  if (intent.memory) next['limits.memory'] = intent.memory; else delete next['limits.memory'];
  for (const [field, key] of Object.entries(CLOUD_INIT_FIELD_MAP)) {
    if (intent[field]) next[key] = intent[field]; else delete next[key];
  }

  const desired = intent.config || {};
  for (const k of Object.keys(currentConfig)) {
    if (CURATED_KEYS.includes(k) || CLOUD_INIT_KEYS.includes(k) || isProtected(k)) continue;
    if (!(k in desired)) delete next[k];
  }
  for (const [k, v] of Object.entries(desired)) next[k] = v;

  return next;
}

// Validates the root disk device's `size` quota — a separate device-level field, not an
// instance config key, so it's edited through its own endpoint rather than folded into
// validateConfigEdit/mergeConfig above. Unlike a storage pool's own `size` (grow-only, see
// validatePoolResize), an instance's disk quota is Incus's normal per-device limit and can
// be shrunk or cleared — Incus itself rejects a shrink below actual usage, so no grow-only
// rule is enforced here.
export function validateDiskSize(size) {
  if (size == null || size === '') return { ok: true, size: '' };
  if (!isValidPoolSize(String(size))) return { ok: false, error: `invalid size "${size}" — use a format like 20GiB, or leave blank for unlimited` };
  return { ok: true, size: String(size) };
}

export function changedKeys(oldConfig = {}, newConfig = {}) {
  const keys = new Set([...Object.keys(oldConfig), ...Object.keys(newConfig)]);
  const changed = [];
  for (const k of keys) if (oldConfig[k] !== newConfig[k]) changed.push(k);
  return changed;
}

// Containers apply CPU/memory live; only a running VM needs a restart for a limit change.
export function restartRequired({ type, running, changed = [] } = {}) {
  if (!running || type !== 'virtual-machine') return false;
  return changed.some((k) => CURATED_KEYS.includes(k));
}
