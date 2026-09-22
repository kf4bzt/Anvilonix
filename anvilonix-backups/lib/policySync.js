import { nextDue } from './backupSchedule.js';

// A cluster policy covers every instance on a source, including ones created
// later. A schedule saved on one instance (origin "instance") is an exception
// and is left alone. Schedules that predate policies have no origin and are
// treated as exceptions too.
export async function ensurePolicySchedules(store, sourceId, policy, instanceNames, now = Date.now()) {
  for (const instance of instanceNames) {
    const existing = await store.getSchedule(sourceId, instance);
    if (existing && existing.origin !== 'policy') continue;
    if (!policy || !policy.enabled) {
      if (existing && existing.origin === 'policy') {
        await store.setSchedule(sourceId, instance, { ...existing, enabled: false, nextDueAt: null });
      }
      continue;
    }
    const nextDueAt = existing && existing.nextDueAt != null ? existing.nextDueAt : nextDue(policy, now);
    await store.setSchedule(sourceId, instance, { ...policy, origin: 'policy', nextDueAt });
  }
}
