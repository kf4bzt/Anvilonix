const active = record => ['created', 'deployed'].includes(record.status);
const deadlineMs = 30 * 60 * 1000;
// Snapshot the check at deployment time; later template edits cannot change it.
export function readinessCheck(template, parameters = {}) {
  if (!template.access) return null;
  const serverName = template.access.hostnameInput && parameters[template.access.hostnameInput];
  return { ...(serverName ? { serverName } : {}), scheme: template.access.scheme, port: template.access.containerPort,
    path: template.readiness?.path || template.access.path || '/',
    statuses: template.readiness?.statuses || [200, 201, 202, 204, 301, 302, 303, 307, 308] };
}
export function classifyReadiness(result, expired = false) {
  if (result.setup === 'failed') return { status: 'setup-failed', message: 'Cloud-init reported installation errors. In Control, open the console and run cloud-init status --long; inspect /var/log/cloud-init-output.log privately.' };
  if (result.setup === 'disabled' || result.setup === 'unknown') return { status: 'unavailable', message: 'Cloud-init completion could not be verified. Check cloud-init status --long in the Control console.' };
  if (result.setup === 'running') return { status: expired ? 'timed-out' : 'installing', message: expired ? 'Installation has not completed within 30 minutes. Check cloud-init status and guest network/package access, then recheck.' : 'Cloud-init is installing packages and configuring the service.' };
  if (result.setup !== 'complete') throw new Error('Invalid readiness result');
  if (result.service === 'responding') return { status: 'ready', message: 'Cloud-init completed and the web endpoint responded. Complete the application setup wizard if required. Browser access and external routing are not tested.' };
  if (result.service === 'not-configured') return { status: 'manual-check', message: 'Cloud-init completed. This template has no web readiness check; verify its CLI, database or network service in Control.' };
  return { status: expired ? 'timed-out' : 'starting', message: result.service === 'tls-error'
    ? 'Installation completed; the local HTTPS check failed certificate validation. Check the service certificate and hostname in Control.'
    : result.service === 'unexpected-status' ? `Installation completed; the web endpoint returned HTTP ${result.httpStatus || 'unknown'}. Check service configuration and logs in Control.`
    : 'Installation completed; the web endpoint is not responding inside the guest. Check service logs and listening ports in Control.' };
}
export function createReadinessVerifier({ store, getClient, getTemplate, now = () => Date.now() }) {
  const checking = new Set();
  let ticking = false, timer;
  async function verify(id, { manual = false } = {}) {
    if (checking.has(id)) return;
    checking.add(id);
    try {
      const record = await store.get(id);
      if (!record || !active(record)) return;
      const started = record.verificationStartedAt || new Date(now()).toISOString();
      const checkedAt = new Date(now()).toISOString();
      const patch = { verificationStartedAt: started, lastCheckedAt: checkedAt };
      try {
        const client = getClient();
        if (!record.controlUrl || record.controlUrl !== client._baseUrl) {
          patch.verification = { status: 'unavailable', message: 'This record is not bound to the current Control connection. Reconnect to its original Control app before verifying.' };
        } else {
          const instances = await client.listInstances(record.serverId);
          if (!Array.isArray(instances)) throw new Error('Invalid instance response');
          const instance = instances.find(i => i.name === record.instanceName);
          patch.instanceStatus = instance?.status || 'Not found';
          if (!instance || instance.status !== 'Running') patch.verification = { status: 'not-running', message: instance ? 'Start the instance in Control, then recheck readiness.' : 'The recorded instance was not found in Control. Check the server and instance name.' };
          else {
            const check = record.readinessCheck !== undefined ? record.readinessCheck : readinessCheck(await getTemplate(record.templateId) || {}, { [record.appAccess?.hostnameInput]: record.appAccess?.hostname });
            const result = await client.checkReadiness(record.serverId, record.instanceName, check);
            patch.verification = { ...classifyReadiness(result, !manual && now() - Date.parse(started) >= deadlineMs), setup: result.setup, service: result.service,
              ...(Number.isInteger(result.httpStatus) ? { httpStatus: result.httpStatus } : {}) };
          }
        }
      } catch (error) {
        patch.verification = { status: 'unavailable', message: [404, 405].includes(error.statusCode)
          ? 'Update Incus Control to enable guest readiness checks.'
          : 'Readiness could not be checked. Check the Control connection, operator permissions, guest agent and python3, then recheck.' };
      }
      if (!manual && now() - Date.parse(started) >= deadlineMs && !['ready', 'manual-check', 'setup-failed'].includes(patch.verification.status)) {
        patch.verification.status = 'timed-out';
        patch.verification.message += ' Automatic checks stopped after 30 minutes; use Recheck readiness to try again.';
      }
      patch.verification.checkedAt = checkedAt;
      patch.serviceStatus = patch.verification.status;
      await store.update(id, patch, { statuses: ['created', 'deployed'] });
    } finally { checking.delete(id); }
  }
  async function tick() {
    if (ticking) return;
    ticking = true;
    try {
      const records = await store.list();
      const candidates = records.filter(r => active(r) && !['ready', 'manual-check', 'setup-failed', 'timed-out'].includes(r.serviceStatus)
        && (!r.lastCheckedAt || now() - Date.parse(r.lastCheckedAt) >= 30000));
      // Two guests at a time; rotate by oldest check so large histories cannot starve.
      candidates.sort((a, b) => (a.lastCheckedAt || '').localeCompare(b.lastCheckedAt || ''));
      for (let i = 0; i < Math.min(candidates.length, 10); i += 2) await Promise.all(candidates.slice(i, i + 2).map(r => verify(r.id)));
    } finally { ticking = false; }
  }
  return { verify, tick,
    start() { if (!timer) { timer = setInterval(() => tick().catch(() => {}), 30000); timer.unref?.(); tick().catch(() => {}); } },
    stop() { clearInterval(timer); timer = undefined; },
  };
}
