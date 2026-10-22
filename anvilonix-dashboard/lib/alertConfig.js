// Alert-rule projection and validation. Control stores whatever it is sent, so every
// value is checked here. Webhook settings are shown as host only (webhook URLs are often
// secrets) and are not editable from Dashboard.
const bad = message => Object.assign(new Error(message), {statusCode: 400, expose: true});
export const RULES = {serverUnreachable: {}, storagePressure: {pct: 1}, memberDown: {}, memberMemoryPressure: {pct: 1}, memberStoragePressure: {pct: 1}, instanceDown: {}, instanceDiskPressure: {pct: 1}, backupFailed: {}, incusOutdated: {}, incusVersionMismatch: {}, gitopsStaleDrift: {hours: 1}};
const whole = (v, min, max, label) => { if (!Number.isInteger(v) || v < min || v > max) throw bad(`${label} must be a whole number from ${min} to ${max}`); return v; };

export function alertView(data) {
  const cfg = data?.config;
  if (!cfg || typeof cfg !== 'object' || typeof cfg.rules !== 'object' || !cfg.rules) throw Object.assign(new Error('Alert configuration unavailable'), {statusCode: 503, expose: true});
  let host = '';
  try { host = cfg.webhook?.url ? new URL(cfg.webhook.url).host : ''; } catch { host = 'invalid URL'; }
  return {rules: Object.fromEntries(Object.keys(RULES).map(k => [k, {enabled: cfg.rules[k]?.enabled !== false, thresholdPct: cfg.rules[k]?.thresholdPct ?? null, thresholdHours: cfg.rules[k]?.thresholdHours ?? null}])),
    webhook: cfg.webhook ? {host, flavor: cfg.webhook.flavor || 'generic'} : null,
    digest: {enabled: !!cfg.digest?.enabled, intervalHours: cfg.digest?.intervalHours || 24}, digestState: data.digestState || null};
}

// Returns the body for Control's update: full rule objects for changed rules only.
export function alertPatch(intent, currentRules) {
  const rules = {}, patch = {};
  for (const [name, r] of Object.entries(intent?.rules || {})) {
    if (!Object.hasOwn(RULES, name)) throw bad(`Unknown alert rule: ${name}`);
    if (!r || typeof r.enabled !== 'boolean') throw bad(`${name} needs an enabled setting`);
    const rule = {...currentRules?.[name], enabled: r.enabled}, kind = RULES[name];
    if (kind.pct) rule.thresholdPct = whole(r.thresholdPct, 1, 100, `${name} threshold`);
    if (kind.hours) rule.thresholdHours = whole(r.thresholdHours, 1, 8760, `${name} hours`);
    rules[name] = rule;
  }
  if (Object.keys(rules).length) patch.rules = rules;
  if (intent?.digest !== undefined) {
    if (typeof intent.digest?.enabled !== 'boolean') throw bad('Digest needs an enabled setting');
    patch.digest = {enabled: intent.digest.enabled, intervalHours: whole(intent.digest.intervalHours, 1, 168, 'Digest interval')};
  }
  if (!Object.keys(patch).length) throw bad('Nothing to save');
  return patch;
}
