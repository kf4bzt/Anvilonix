const HOUR = 3600000;
const DAY = 86400000;

export function staleAfter(kind) {
  if (kind === 'hourly') return 2 * HOUR;
  if (kind === 'weekly') return 8 * DAY;
  return 2 * DAY;
}

// Newest successful run is first when `runs` is newest-first, which is how
// the backup store returns them.
export function protectionFor({ schedule = null, runs = [], now = Date.now() } = {}) {
  const success = runs.find((run) => run && run.status === 'success');
  const lastSuccessAt = success ? (success.finishedAt || success.startedAt || success.timestamp || '') : '';
  const offsite = success ? (success.remoteStatus || '') : '';
  let attention = !lastSuccessAt;
  if (lastSuccessAt && schedule && schedule.enabled) {
    const age = now - Date.parse(lastSuccessAt);
    if (Number.isFinite(age) && age > staleAfter(schedule.kind)) attention = true;
  }
  if (offsite === 'failed') attention = true;
  return {
    lastSuccessAt,
    scheduleLabel: schedule && schedule.enabled ? schedule.kind : '',
    portable: !!(schedule && schedule.portable),
    offsite,
    attention,
  };
}
