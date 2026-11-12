const PROBE_REPLY = 'incus-control-connection-ok';

// Only fixed classifications leave the service. Upstream errors can include
// addresses, certificate paths, credentials, or guest output.
export function classifyConnectionError(error, phase) {
  const message = String(error?.message || '').toLowerCase();
  const code = error?.code;
  if (message.includes('fingerprint') || message.includes('certificate mismatch')) return {
    code: 'certificate_mismatch', summary: 'The Incus server certificate does not match the saved fingerprint.',
    nextAction: 'Verify the server certificate independently, then update its saved fingerprint if the change is legitimate.',
  };
  if (error?.statusCode === 401 || error?.statusCode === 403) return {
    code: 'access_denied', summary: 'Incus denied access to this check.',
    nextAction: 'Check the dashboard client certificate trust and its permissions for this server and project.',
  };
  if (code === 'DIAGNOSTIC_TIMEOUT' || message.includes('timed out') || message.includes('timeout')) return {
    code: 'timeout', summary: 'The connection check did not finish within its time limit.',
    nextAction: 'Check server availability, network reachability, and whether Incus or the guest is responding slowly. Retry after resolving the delay.',
  };
  if (message.includes('invalid incus response')) return {
    code: 'invalid_api_response', summary: 'The endpoint did not return a recognizable Incus server response.',
    nextAction: 'Check that the saved server URL points to the Incus API rather than a website, login page, or unrelated proxy upstream.',
  };
  if (/tls|ssl|bad certificate|certificate required/.test(message)) return {
    code: 'tls_handshake_failed', summary: 'The TLS handshake with Incus could not complete.',
    nextAction: 'Check that the dashboard certificate and private key match, that Incus trusts the client certificate, and that the server accepts the configured TLS connection.',
  };
  if (code === 'ENOENT' || message.includes('client cert') || message.includes('client key')) return {
    code: 'client_credentials_unavailable', summary: 'The dashboard could not load its Incus client credentials.',
    nextAction: 'Check the dashboard certificate/key configuration and mounted files. Do not paste private keys into a report.',
  };
  if (/agent.*(?:not|n't).*(?:running|available|respond)|(?:connect|contact).*agent|agent.*unavailable/.test(message)) return {
    code: 'guest_agent_unavailable', summary: 'The VM guest agent could not accept the execution probe.',
    nextAction: 'Check that incus-agent is installed and running in the VM, or use Serial console. A serial login prompt must be configured in the guest.',
  };
  if (phase === 'instance' && error?.statusCode === 404) return {
    code: 'instance_not_found', summary: 'The selected instance is no longer available on this server.',
    nextAction: 'Refresh the workload list and select the instance again.',
  };
  if (['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN'].includes(code)
      || /cannot reach|econnrefused|enotfound|ehostunreach/.test(message)) return {
    code: 'server_unreachable', summary: 'The dashboard could not reach the Incus API.',
    nextAction: 'Check the saved server address, HTTPS API listener, DNS, firewall, and connectivity from the dashboard host.',
  };
  return {
    code: phase === 'guest' ? 'guest_execution_failed' : 'request_failed',
    summary: phase === 'guest' ? 'The guest execution probe failed.' : 'The connection check could not complete.',
    nextAction: phase === 'guest'
      ? 'Check guest health and shell availability. Try Serial console to inspect the guest without relying on its agent.'
      : 'Check the Incus service and dashboard logs locally. Redact addresses and credentials before sharing logs.',
  };
}

export async function runConnectionDiagnostics({ server, instanceName, clientFactory, timeoutMs = 8000, track = () => {} }) {
  const startedAt = new Date().toISOString();
  const stages = [];
  const add = (id, label, status, summary, extra = {}) => {
    const stage = { id, label, status, summary, checkedAt: new Date().toISOString(), ...extra };
    stages.push(stage);
    return stage;
  };
  const check = async (id, label, task, phase) => {
    const started = Date.now();
    let timer;
    const operation = Promise.resolve().then(task);
    track(operation);
    try {
      const value = await Promise.race([operation, new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('Diagnostic timed out'), { code: 'DIAGNOSTIC_TIMEOUT' })), timeoutMs);
      })]);
      return { value, durationMs: Date.now() - started };
    } catch (error) {
      const result = classifyConnectionError(error, phase);
      add(id, label, 'failed', result.summary,
        { code: result.code, nextAction: result.nextAction, durationMs: Date.now() - started });
      return null;
    } finally { clearTimeout(timer); }
  };
  const skipGuest = summary => {
    add('instance', 'Instance availability', 'skipped', summary);
    add('guest', 'Guest execution', 'skipped', 'The guest probe was not run.');
  };
  const finish = () => {
    add('interactive-console', 'Interactive console session', 'skipped',
      'This check does not open or take over a guest console. Connect normally to test the interactive session.');
    return { schemaVersion: 1, startedAt, completedAt: new Date().toISOString(), stages };
  };
  let client;
  const api = await check('incus-api', 'Dashboard → Incus API', async () => {
    client = await clientFactory(server);
    const info = await client.serverInfo();
    if (!info || typeof info !== 'object' || Array.isArray(info)) throw new Error('Invalid Incus response');
    return info;
  }, 'api');
  if (!api) {
    const denied = stages[0]?.code === 'access_denied';
    if (denied) {
      stages[0].status = 'passed';
      stages[0].summary = 'The Incus API responded but denied authorization.';
      delete stages[0].code;
      delete stages[0].nextAction;
    }
    add('incus-auth', 'Incus authorization', denied ? 'failed' : 'skipped',
      denied ? 'Incus denied the dashboard client access.' : 'API connectivity must succeed before authorization can be assessed.',
      denied ? { code: 'access_denied', nextAction: 'Check the dashboard client certificate trust and its access permissions.' } : {});
    skipGuest('API connectivity must succeed before checking the instance.');
    return finish();
  }
  add('incus-api', 'Dashboard → Incus API', 'passed', 'The Incus API responded through the dashboard’s certificate-pinned connection.', { durationMs: api.durationMs });
  const trusted = api.value?.auth;
  const auth = add('incus-auth', 'Incus authorization', trusted === 'trusted' ? 'passed' : trusted === 'untrusted' ? 'failed' : 'warning',
    trusted === 'trusted' ? 'Incus recognizes the dashboard client as trusted.'
      : trusted === 'untrusted' ? 'Incus does not trust the dashboard client certificate.'
        : 'Incus did not report client trust status. A selected-instance read can provide additional evidence.',
    trusted === 'untrusted' ? { code: 'client_not_trusted', nextAction: 'Trust the dashboard client certificate on the intended Incus server and check its access permissions.' } : {});
  if (trusted === 'untrusted') {
    skipGuest('Client authorization must succeed before checking the instance.');
    return finish();
  }
  if (!instanceName) {
    skipGuest('Select an instance to check its state and guest execution.');
    return finish();
  }
  const instance = await check('instance', 'Instance availability', () => client.getInstance(instanceName), 'instance');
  if (!instance) {
    add('guest', 'Guest execution', 'skipped', 'Instance availability must succeed before running the guest probe.');
    return finish();
  }
  if (!instance.value || instance.value.name !== instanceName) {
    add('instance', 'Instance availability', 'failed', 'Incus did not return the expected instance identity.', { code: 'instance_identity_mismatch', nextAction: 'Refresh the workload list and check the selected server before retrying.' });
    add('guest', 'Guest execution', 'skipped', 'The guest probe was not run because the instance identity could not be verified.');
    return finish();
  }
  if (trusted !== 'trusted') {
    auth.status = 'passed';
    auth.summary = 'Access to the selected instance API succeeded.';
  }
  const running = instance.value.status === 'Running';
  add('instance', 'Instance availability', running ? 'passed' : 'warning',
    running ? 'The selected instance exists and is running.' : 'The selected instance is not running.',
    { durationMs: instance.durationMs, ...(running ? {} : { code: 'instance_not_running', nextAction: 'Start the instance when appropriate, then run the checks again.' }) });
  if (!running) {
    add('guest', 'Guest execution', 'skipped', 'The guest probe is only run on a running instance.');
    return finish();
  }
  const os = String(instance.value.config?.['image.os'] || '').toLowerCase();
  const command = os.includes('windows') ? ['cmd.exe', '/c', `echo ${PROBE_REPLY}`]
    : ['/bin/sh', '-c', `printf '${PROBE_REPLY}\\n'`];
  const guest = await check('guest', 'Guest execution', () => client.execNonInteractive(instanceName, command), 'guest');
  if (guest) {
    const ok = guest.value?.returnCode === 0 && String(guest.value?.stdout || '').trim() === PROBE_REPLY;
    add('guest', 'Guest execution', ok ? 'passed' : 'warning',
      ok ? 'A fixed read-only shell probe returned the expected reply.' : 'The guest did not return the expected shell-probe reply.',
      { durationMs: guest.durationMs, ...(ok ? {} : { code: 'guest_probe_unavailable', nextAction: 'Check the guest shell and agent. A missing shell does not prove that the VM agent is missing; try Serial console for further inspection.' }) });
  }
  return finish();
}
