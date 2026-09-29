import { remoteKey } from './remoteKey.js';

// Only destination fields are persisted; never serialize credentials or full config.
function hostLabel(value) {
  try {
    const url = new URL(String(value).includes('://') ? String(value) : `https://${value}`);
    return url.host;
  } catch { return '(host unavailable)'; }
}
export function remoteLocation(target, sourceId, instance, name) {
  const config = target.config || {};
  const key = remoteKey(sourceId, instance, name);
  if (target.type === 's3') return `S3 ${hostLabel(config.endpoint)}${config.port ? ` (port ${config.port})` : ''} / ${config.bucket || '(bucket unavailable)'}/${key}`;
  if (target.type === 'sftp') return `SFTP ${hostLabel(config.host)} (port ${config.port || 22}) — ${String(config.path || '.').replace(/\/+$/, '')}/${key}`;
  return 'Destination unavailable';
}

export async function describeRunLocation(run, storageTarget) {
  let current;
  if (run.name) {
    try { current = storageTarget.location?.(remoteKey(run.sourceId, run.instance, run.name)); } catch { /* malformed legacy run */ }
  }
  const recorded = run.localLocation;
  if (recorded && recorded !== current) return { local: recorded, availability: 'Recorded at run time; outside current storage root, availability not checked' };
  if (!current) return { local: recorded || 'Not recorded', availability: run.status === 'running' ? 'Backup in progress' : 'No archive location available' };
  try {
    await storageTarget.stat(remoteKey(run.sourceId, run.instance, run.name));
    return { local: current, availability: recorded ? 'Archive present' : 'Archive found in current storage (historical destination not recorded)' };
  } catch (error) {
    return {
      local: recorded || current,
      availability: error.code === 'ENOENT'
        ? (recorded ? 'Archive no longer present (possibly removed by retention)' : 'Expected current location; archive not found, historical destination unknown')
        : 'Availability could not be checked',
    };
  }
}
