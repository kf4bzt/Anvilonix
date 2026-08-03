// Pure logic for Phase 2 (image freshness): no I/O. image.serial values are
// zero-padded YYYYMMDD_HH:MM strings, so plain string comparison sorts them
// chronologically correctly — no date parsing needed.

export function imageMetaFromInstanceConfig(config = {}) {
  const os = config['image.os'] || '';
  const release = config['image.release'] || '';
  const serial = config['image.serial'] || '';
  if (!os || !release || !serial) return null;
  return { os, release, serial, arch: config['image.architecture'] || '', variant: config['image.variant'] || '' };
}

export function isImageOutdated(currentSerial, latestSerial) {
  if (!currentSerial || !latestSerial) return false;
  return currentSerial < latestSerial;
}

export function findLatestSerial(catalogEntries, instanceMeta) {
  const os = String(instanceMeta.os || '').toLowerCase();
  const release = String(instanceMeta.release || '').toLowerCase();
  const variant = String(instanceMeta.variant || '').toLowerCase();
  const matches = (catalogEntries || []).filter((e) => {
    if (String(e.os || '').toLowerCase() !== os) return false;
    const releaseHit = String(e.release || '').toLowerCase() === release || String(e.releaseRaw || '').toLowerCase() === release;
    if (!releaseHit) return false;
    if (variant && String(e.variant || '').toLowerCase() !== variant) return false;
    return instanceMeta.isVm ? !!e.vm : !!e.container;
  });
  if (!matches.length) return null;
  return matches.reduce((max, e) => (e.serial > max ? e.serial : max), matches[0].serial);
}
