// After a restart, work that was in flight becomes needs-attention and is never replayed.
// These checks read live state with an administrator's session and report whether the
// change the job asked for is visible. Only a positive observation ever resolves a job:
// "not seen" can also mean an operation is still running at Incus, so it is only noted.
const enc = encodeURIComponent;
const base = job => `/api/servers/${enc(job.serverId)}`;
const present = note => ({effect: 'present', note}), absent = note => ({effect: 'absent', note}), unknown = {effect: 'unknown'};
const missing = e => e?.status === 404;
const instances = async (request, job) => { const l = await request(`${base(job)}/instances`); if (!Array.isArray(l)) throw new Error('bad list'); return l; };
const uuidOf = async (request, job, name) => (await request(`${base(job)}/instances/${enc(name)}`)).config?.['volatile.uuid'];
const resource = async (request, job, kind, name) => { try { return await request(`${base(job)}/${kind}/${enc(name)}`); } catch (e) { if (missing(e)) return null; throw e; } };
const POWER = {stop: 'Stopped', start: 'Running'};

export const VERIFIERS = {
  async 'rename-instance'(request, job) {
    const {newName, expectedUuid} = job.intent, names = (await instances(request, job)).map(i => i.name), hasNew = names.includes(newName), hasOld = names.includes(job.instanceName);
    if (hasNew && !hasOld) return await uuidOf(request, job, newName) === expectedUuid ? present(`the instance is now named ${newName}`) : unknown;
    if (hasOld && !hasNew) return await uuidOf(request, job, job.instanceName) === expectedUuid ? absent('the instance still has its original name') : unknown;
    return unknown;
  },
  async 'delete-instance'(request, job) {
    if (!(await instances(request, job)).some(i => i.name === job.instanceName)) return present('the instance is no longer listed');
    return await uuidOf(request, job, job.instanceName) === job.intent.expectedUuid ? absent('the instance is still present') : unknown;
  },
  async stop(request, job) { return powerCheck(request, job); },
  async start(request, job) { return powerCheck(request, job); },
  async 'create-pool'(request, job) { const p = await resource(request, job, 'storage-pools', job.intent.name); return p ? (p.status === 'Created' ? present('the storage pool exists') : unknown) : absent('the storage pool does not exist'); },
  async 'grow-pool'(request, job) { const p = await resource(request, job, 'storage-pools', job.intent.name); if (!p) return unknown; return p.config?.size === job.intent.size ? present(`the pool size is ${job.intent.size}`) : p.config?.size === job.intent.currentSize ? absent('the pool still has its previous size') : unknown; },
  async 'delete-pool'(request, job) { return await resource(request, job, 'storage-pools', job.intent.name) ? absent('the storage pool still exists') : present('the storage pool no longer exists'); },
  async 'create-bridge'(request, job) { const n = await resource(request, job, 'networks', job.intent.name); return n ? (n.status === 'Created' && n.type === 'bridge' ? present('the bridge exists') : unknown) : absent('the bridge does not exist'); },
  async 'delete-network'(request, job) { return await resource(request, job, 'networks', job.intent.name) ? absent('the network still exists') : present('the network no longer exists'); },
};
async function powerCheck(request, job) {
  const want = POWER[job.intent?.action], row = (await instances(request, job)).find(i => i.name === job.instanceName);
  if (!want || !row) return unknown;
  return row.status === want ? present(`the instance is ${want}`) : absent(`the instance is ${row.status}`);
}

// Checks up to `limit` needs-attention jobs and returns the updates to apply. Reads only.
export async function reconcileJobs({jobs, request, registry, now, limit = 25, maxAgeMs = 7 * 86400000}) {
  const out = [];
  for (const job of jobs) {
    if (out.length >= limit) break;
    if (job.status !== 'needs-attention' || !job.intent || !Object.hasOwn(VERIFIERS, job.kind)) continue;
    if (now - Date.parse(job.finishedAt || job.deployedAt) > maxAgeMs) continue;
    const target = registry.find(s => s.id === job.serverId);
    if (!target || target.apiUrl !== job.connection?.apiUrl || target.fingerprint !== job.connection?.fingerprint) continue;
    try { const r = await VERIFIERS[job.kind](request, job); if (r.effect !== 'unknown') out.push({job, ...r}); } catch { /* unavailable: leave it for the next sign-in */ }
  }
  return out;
}
