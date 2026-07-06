import nodeCron from 'node-cron';
import { redactSecrets } from './redact.js';

export function createScheduler({ store, runPlaybook, cron = nodeCron }) {
  const tasks = new Map(); // scheduleId -> cron task

  function stop() {
    for (const t of tasks.values()) t.stop();
    tasks.clear();
  }

  async function reload() {
    stop();
    for (const s of await store.list()) {
      if (!s.enabled || !cron.validate(s.cron)) continue;
      tasks.set(s.id, cron.schedule(s.cron, () => fire(s.id).catch(() => {})));
    }
  }

  async function fire(id) {
    try {
      const schedule = (await store.list()).find((s) => s.id === id);
      if (!schedule) return;
      let status;
      try {
        const result = await runPlaybook({ folderId: schedule.folderId, playbook: schedule.playbook });
        status = result?.status || 'unknown';
      } catch (err) {
        status = err.message === 'already running' ? 'skipped' : 'error';
      }
      await store.update(id, { lastRun: new Date().toISOString(), lastResult: status });
    } catch (err) {
      // A store I/O fault must never crash the always-on scheduler.
      // Empty secrets array: scheduler lacks access to webhook/session secrets, so this is a safety net.
      console.error(`schedule ${id} fire failed:`, redactSecrets(err.message, []));
    }
  }

  return { reload, stop, fire };
}
