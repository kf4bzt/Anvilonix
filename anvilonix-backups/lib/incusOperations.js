// Whether Incus is still doing anything that could be a backup of, or work on,
// an instance. Shared by interrupted-run review and by the safety queue after
// it deliberately stops an upload. Fails closed: anything it can't parse or
// classify counts as active.
const DONE = ['Success', 'Failure', 'Cancelled'];

export async function instanceOperationActive(client, instance) {
  const operations = await client.getOperations();
  if (!operations || Array.isArray(operations) || typeof operations !== 'object' || Object.values(operations).some((v) => !Array.isArray(v))) {
    throw Object.assign(new Error('Cannot verify source operations'), { statusCode: 409, expose: true });
  }
  const rows = Object.values(operations).flat();
  if (rows.length > 10000) throw Object.assign(new Error('Source operation inventory is too large'), { statusCode: 409, expose: true });
  const path = '/instances/' + encodeURIComponent(instance);
  return rows.some((o) => !o || typeof o !== 'object' || (!DONE.includes(o.status) && (
    String(o.description || '').toLowerCase().includes('back')
    || Object.values(o.resources || {}).flat().some((v) => typeof v === 'string' && (v.split('?')[0].endsWith(path) || v.includes(path + '/backups/')))
  )));
}

// After the engine itself stopped a transfer, Incus may take a moment to notice
// the closed stream and end its export. Poll until it has, or give up.
export async function waitForInstanceOperationsToEnd(client, instance, { timeoutMs = 120000, intervalMs = 5000, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), clock = () => Date.now() } = {}) {
  const deadline = clock() + timeoutMs;
  for (;;) {
    let active;
    try { active = await instanceOperationActive(client, instance); } catch { active = true; }
    if (!active) return true;
    if (clock() >= deadline) return false;
    await sleep(intervalMs);
  }
}
