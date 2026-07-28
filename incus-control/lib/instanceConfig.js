// Pure helpers for editing an instance's config: curated limits + description + an
// advanced key/value table. No I/O — consumed by routes/instances.js, unit-tested here.

export const CURATED_KEYS = ['limits.cpu', 'limits.memory'];
export const PROTECTED_PREFIXES = ['volatile.', 'image.'];

const KEY_RE = /^[a-z0-9]([a-z0-9._-]*)$/;
const MEMORY_RE = /^(\d+|\d+(\.\d+)?(%|[KMGTP]i?B|B))$/;
const CPU_RE = /^\d+([,-]\d+)*$/;

function isProtected(key) {
  return PROTECTED_PREFIXES.some((p) => key.startsWith(p));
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
    if (!CPU_RE.test(String(cpu))) throw fail('CPU limit must be a whole number of cores or an Incus CPU set (e.g. 2, 0-3, or 2,4)');
    intent.cpu = String(cpu);
  } else intent.cpu = '';

  const memory = body.memory;
  if (memory != null && memory !== '') {
    if (!MEMORY_RE.test(String(memory))) throw fail('Memory limit must be a byte count or a size like 512MiB, 2GiB, or 50%');
    intent.memory = String(memory);
  } else intent.memory = '';

  const config = {};
  const raw = body.config;
  if (raw != null) {
    if (typeof raw !== 'object' || Array.isArray(raw)) throw fail('config must be an object of key/value strings');
    for (const [k, v] of Object.entries(raw)) {
      if (!KEY_RE.test(k)) throw fail(`invalid config key: ${k}`);
      if (CURATED_KEYS.includes(k)) throw fail(`use the CPU/Memory fields for ${k}, not the advanced table`);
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

  const desired = intent.config || {};
  for (const k of Object.keys(currentConfig)) {
    if (CURATED_KEYS.includes(k) || isProtected(k)) continue;
    if (!(k in desired)) delete next[k];
  }
  for (const [k, v] of Object.entries(desired)) next[k] = v;

  return next;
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
