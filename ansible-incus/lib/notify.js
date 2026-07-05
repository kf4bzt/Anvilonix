export function shouldNotify(on, status) {
  if (on === 'both') return true;
  if (on === 'success') return status === 'success';
  return status !== 'success'; // 'failure' (default): failed/cancelled/error
}

export function buildPayload(run) {
  const dur = run.startedAt && run.endedAt
    ? `${((new Date(run.endedAt) - new Date(run.startedAt)) / 1000).toFixed(1)}s`
    : '—';
  const emoji = run.status === 'success' ? '✅' : run.status === 'cancelled' ? '⛔' : '❌';
  const exit = run.exitCode != null ? ` (exit ${run.exitCode})` : '';
  return { content: `${emoji} Ansible ${run.type} run \`${run.target}\` — ${run.status}${exit} in ${dur} · run ${run.id}` };
}

export async function sendNotification({ webhookUrl, on, run, fetchFn = globalThis.fetch }) {
  if (!webhookUrl || !shouldNotify(on, run.status)) return { sent: false };
  try {
    const res = await fetchFn(webhookUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(buildPayload(run)),
    });
    return { sent: true, ok: res.ok, status: res.status };
  } catch (err) {
    return { sent: false, error: err.message };
  }
}

export function attachNotifier({ runner, getConfig, store, fetchFn = globalThis.fetch }) {
  runner.on('status', async ({ runId }) => {
    try {
      const cfg = await getConfig();
      if (!cfg.notify?.webhookUrl) return;
      const run = (await store.list()).find((r) => r.id === runId);
      if (!run) return;
      await sendNotification({ webhookUrl: cfg.notify.webhookUrl, on: cfg.notify.on || 'failure', run, fetchFn });
    } catch {
      // Notifications must never crash a run.
    }
  });
}
