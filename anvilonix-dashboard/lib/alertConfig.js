// Alert-rule projection and validation. Control stores whatever it is sent, so every
// value is checked here. Webhook settings are shown as host only (webhook URLs are often
// secrets); the URL and auth value are write-only.
const bad = message => Object.assign(new Error(message), {statusCode: 400, expose: true});
// Time thresholds: field, range and label. The last four rules are evaluated by Monitoring.
export const TIME = {hours: ['thresholdHours', 1, 8760, 'hours'], minutes: ['thresholdMinutes', 1, 1440, 'minutes'], days: ['thresholdDays', 1, 365, 'days']};
export const RULES = {serverUnreachable: {}, storagePressure: {pct: 1}, memberDown: {}, memberMemoryPressure: {pct: 1}, memberStoragePressure: {pct: 1}, instanceDown: {}, instanceDiskPressure: {pct: 1}, backupFailed: {}, incusOutdated: {}, incusVersionMismatch: {}, gitopsStaleDrift: {time: 'hours'}, instanceCpuSustained: {pct: 1, time: 'minutes'}, instanceMemorySustained: {pct: 1, time: 'minutes'}, capacityForecast: {time: 'days'}, certificateExpiry: {time: 'days'}, backupSizeLimit: {pct: 1}};
const whole = (v, min, max, label) => { if (!Number.isInteger(v) || v < min || v > max) throw bad(`${label} must be a whole number from ${min} to ${max}`); return v; };

// Control's default thresholds (incus-control lib/alertRules.js DEFAULT_RULES).
const DEFAULT_THRESHOLDS = {storagePressure: {thresholdPct: 85}, memberMemoryPressure: {thresholdPct: 85}, memberStoragePressure: {thresholdPct: 85}, instanceDiskPressure: {thresholdPct: 85}, gitopsStaleDrift: {thresholdHours: 24}, instanceCpuSustained: {thresholdPct: 90, thresholdMinutes: 15}, instanceMemorySustained: {thresholdPct: 95, thresholdMinutes: 10}, capacityForecast: {thresholdDays: 14}, certificateExpiry: {thresholdDays: 14}, backupSizeLimit: {thresholdPct: 80}};
export function alertView(data) {
  const cfg = data?.config;
  if (!cfg || typeof cfg !== 'object' || typeof cfg.rules !== 'object' || !cfg.rules) throw Object.assign(new Error('Alert configuration unavailable'), {statusCode: 503, expose: true});
  let host = '';
  try { host = cfg.webhook?.url ? new URL(cfg.webhook.url).host : ''; } catch { host = 'invalid URL'; }
  // A rule this Control doesn't report yet (added in a later release) gets Control's default
  // thresholds, so it is never shown, or saved back, without one.
  const rule = k => ({...DEFAULT_THRESHOLDS[k], ...cfg.rules[k]});
  return {rules: Object.fromEntries(Object.keys(RULES).map(k => [k, {enabled: rule(k).enabled !== false, thresholdPct: rule(k).thresholdPct ?? null, ...Object.fromEntries(Object.values(TIME).map(([field]) => [field, rule(k)[field] ?? null]))}])),
    webhook: cfg.webhook ? {host, flavor: cfg.webhook.flavor || 'generic', authHeader: cfg.webhook.authHeader || '', minSeverity: SEVERITIES.includes(cfg.webhook.minSeverity) ? cfg.webhook.minSeverity : 'info'} : null,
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
    if (kind.time) { const [field, min, max, label] = TIME[kind.time]; rule[field] = whole(r[field], min, max, `${name} ${label}`); }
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

// Webhook management. Control's update keeps any stored secret when none is sent, so a
// changed destination without a new secret is applied as remove-then-set: the old token
// must never be sent to a different host. Control fetches the URL server-side.
export const FLAVORS = ['ntfy', 'slack', 'discord', 'generic'];
export const SEVERITIES = ['info', 'warning', 'critical'];
const FORBIDDEN_HEADERS = ['host', 'content-length', 'content-type', 'transfer-encoding', 'connection', 'cookie', 'upgrade'];
const hostOf = u => { try { const x = new URL(u); return `${x.protocol}//${x.host}`; } catch { return ''; } };
export function webhookChange(intent, current) {
  const url = intent?.url || current?.url || '';
  let u; try { u = new URL(url); } catch { throw bad('Enter a valid webhook URL'); }
  if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password || u.hash || url.length > 2048) throw bad('Webhook URL must be http(s) with no embedded credentials or fragment');
  const flavor = intent?.flavor ?? current?.flavor ?? 'generic', authHeader = String(intent?.authHeader ?? current?.authHeader ?? '');
  if (!FLAVORS.includes(flavor)) throw bad('Choose ntfy, slack, discord or generic');
  // ntfy publishes to the server root with the topic in the body, so the URL must name the topic.
  if (flavor === 'ntfy' && !u.pathname.split('/').filter(Boolean).length) throw bad('An ntfy URL must end with the topic, for example https://ntfy.sh/my-lab-alerts');
  const minSeverity = intent?.minSeverity ?? current?.minSeverity ?? 'info';
  if (!SEVERITIES.includes(minSeverity)) throw bad('Choose info, warning or critical as the minimum severity');
  if (authHeader && (!/^[A-Za-z0-9-]{1,64}$/.test(authHeader) || FORBIDDEN_HEADERS.includes(authHeader.toLowerCase()))) throw bad('Invalid auth header name');
  const secret = intent?.secret;
  if (secret !== undefined && secret !== '' && (typeof secret !== 'string' || secret.length > 1024 || /[\r\n\0]/.test(secret))) throw bad('Invalid auth value');
  if (secret && !authHeader) throw bad('Name the auth header to send the value in');
  if (intent?.confirmHost !== u.host) throw bad('Type the exact webhook host to confirm');
  const destinationChanged = !!current?.url && hostOf(current.url) !== hostOf(url);
  return {put: {url, flavor, minSeverity, authHeader, ...(secret ? {secret: {token: secret}} : {})}, dropOldSecret: destinationChanged && !secret, cleartext: u.protocol === 'http:', host: u.host};
}
export const webhookHost = url => { try { return new URL(url).host; } catch { return ''; } };
