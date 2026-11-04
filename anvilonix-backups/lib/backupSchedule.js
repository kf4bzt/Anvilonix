import {archiveLimitGiB} from './archiveLimit.js';
// Pure backup-schedule logic. Times are UTC. No I/O.

function clampInt(value, min, max, dflt) {
  const n = Number.parseInt(value, 10);
  if (Number.isNaN(n)) return dflt;
  return Math.min(max, Math.max(min, n));
}

export function parseSchedule(body = {}) {
  const kind = ['hourly', 'daily', 'weekly'].includes(body.kind) ? body.kind : 'daily';
  const destinationMode = body.destinationMode ?? (body.targetId ? 'target' : 'local');
  if (!['local','target','s3'].includes(destinationMode)) throw Object.assign(new Error('Invalid backup destination mode'), {statusCode:400,expose:true});
  if (destinationMode === 's3' && !body.targetId) throw Object.assign(new Error('S3 only requires a target'), {statusCode:400,expose:true});
  const limit=archiveLimitGiB(body.archiveLimitGiB,destinationMode);
  if(body.pairIndependentData!==undefined&&typeof body.pairIndependentData!=='boolean')throw Object.assign(Error('Invalid data pairing selection'),{statusCode:400,expose:true});
  if(body.pairIndependentData&&(destinationMode!=='s3'||archiveLimitGiB(body.dataArchiveLimitGiB,'s3')===null))throw Object.assign(Error('Pairing requires S3 only and an explicit data transfer ceiling'),{statusCode:400,expose:true});
  // S3-only coverage: 'full' (system disk and dependent volumes; refused while an
  // attached volume isn't dependent) or 'system' (system disk only, a partial archive).
  if(body.scope!==undefined&&!['full','system'].includes(body.scope))throw Object.assign(Error('Invalid backup coverage'),{statusCode:400,expose:true});
  if(body.scope==='system'&&destinationMode!=='s3')throw Object.assign(Error('System disk only coverage requires S3 only'),{statusCode:400,expose:true});
  if(body.scope==='system'&&body.pairIndependentData)throw Object.assign(Error('Paired archives already export the system disk separately'),{statusCode:400,expose:true});
  return {
    ...(body.pairIndependentData!==undefined?{pairIndependentData:body.pairIndependentData,...(body.pairIndependentData?{dataArchiveLimitGiB:body.dataArchiveLimitGiB}:{})}:{}),
    ...(limit!==null?{archiveLimitGiB:limit}:{}),
    destinationMode,
    ...(destinationMode==='s3'?{scope:body.scope==='system'?'system':'full',includeSnapshots:body.includeSnapshots!==false}:{}),
    enabled: !!body.enabled,
    kind,
    minute: clampInt(body.minute, 0, 59, 0),
    hour: clampInt(body.hour, 0, 23, 0),
    weekday: clampInt(body.weekday, 0, 6, 0),
    retention: { keepLast: clampInt(body.keepLast, 0, 1000, 0), keepDays: clampInt(body.keepDays, 0, 3650, 0) },
    // null = local only. A remote copy is additive (Phase 3) — local always
    // remains the canonical copy list/download/delete read from.
    targetId: destinationMode!=='local' && body.targetId ? String(body.targetId).slice(0, 64) : null,
    // A portable export can be imported onto a rebuilt cluster. The fast
    // export (optimized storage) only restores onto the same storage driver.
    portable: !!body.portable,
  };
}

const HOUR = 3600000;
const DAY = 86400000;

export function nextDue(schedule, fromEpoch) {
  const f = new Date(fromEpoch);
  const y = f.getUTCFullYear(); const mo = f.getUTCMonth(); const day = f.getUTCDate();
  if (schedule.kind === 'hourly') {
    let t = Date.UTC(y, mo, day, f.getUTCHours(), schedule.minute, 0, 0);
    if (t <= fromEpoch) t += HOUR;
    return t;
  }
  if (schedule.kind === 'daily') {
    let t = Date.UTC(y, mo, day, schedule.hour, schedule.minute, 0, 0);
    if (t <= fromEpoch) t += DAY;
    return t;
  }
  // weekly
  const t = Date.UTC(y, mo, day, schedule.hour, schedule.minute, 0, 0);
  let delta = (schedule.weekday - new Date(t).getUTCDay() + 7) % 7;
  if (delta === 0 && t <= fromEpoch) delta = 7;
  return t + delta * DAY;
}

export function dueSchedules(schedules = {}, nowEpoch) {
  const out = [];
  for (const [key, entry] of Object.entries(schedules)) {
    if (!entry || !entry.enabled || entry.nextDueAt == null) continue;
    if (entry.nextDueAt <= nowEpoch) {
      const [sourceId, instance] = key.split(' ');
      out.push({ sourceId, instance, schedule: entry });
    }
  }
  return out;
}
