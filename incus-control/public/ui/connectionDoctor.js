import { $, alertDialog } from './core.js';
import { appState } from './state.js';
import { probeConsoleWebSocket, probeInteractiveConsole, formatConnectionReport } from '/connectionDoctor.js';

const stageLabels = [
  ['dashboard-http', 'Browser → dashboard HTTP'], ['browser-websocket', 'Browser → proxy → dashboard'],
  ['incus-api', 'Dashboard → Incus API'], ['incus-auth', 'Incus authorization'],
  ['instance', 'Instance availability'], ['guest', 'Guest execution'],
  ['interactive-console', 'Interactive console session'],
];
let generation = 0;
let controller = null;
let targetServer = null;
let report = null;
let stages = new Map();

function renderStages() {
  const list = $('#doctor-results');
  list.replaceChildren();
  const statusNames = { passed: 'Passed', failed: 'Failed', warning: 'Needs attention', skipped: 'Not tested', running: 'Checking' };
  for (const [id, label] of stageLabels) {
    const stage = stages.get(id);
    const card = document.createElement('article');
    card.className = `doctor-stage ${stage?.status || 'skipped'}`;
    const head = document.createElement('div'); head.className = 'doctor-stage-head';
    const heading = document.createElement('h3'); heading.textContent = label;
    const status = document.createElement('span'); status.className = 'doctor-stage-status';
    status.textContent = stage ? statusNames[stage.status] : 'Not run';
    head.append(heading, status); card.append(head);
    const summary = document.createElement('p'); summary.textContent = stage?.summary || 'Run the checks to collect evidence.';
    card.append(summary);
    for (const item of stage?.evidence || []) {
      const evidence = document.createElement('p'); evidence.className = 'doctor-evidence'; evidence.textContent = item; card.append(evidence);
    }
    if (stage?.nextAction) {
      const next = document.createElement('p'); next.className = 'doctor-next'; next.textContent = `Next: ${stage.nextAction}`; card.append(next);
    }
    if (Number.isFinite(stage?.durationMs)) {
      const timing = document.createElement('small'); timing.textContent = `${stage.durationMs} ms`; card.append(timing);
    }
    list.append(card);
  }
}

function updateSessionControls() {
  const available = !!targetServer && !!$('#doctor-instance').value;
  $('#doctor-full-session').disabled = !available;
  if (!available) $('#doctor-full-session').checked = false;
  $('#doctor-session-mode').disabled = !available || !$('#doctor-full-session').checked;
}

function clearResults() {
  report = null;
  stages = new Map();
  $('#doctor-copy').disabled = true;
  $('#doctor-report').textContent = '';
  $('#doctor-checked-at').textContent = '';
  $('#doctor-summary').textContent = 'Target changed. Run the checks to collect fresh evidence.';
  renderStages();
}

function stopCheck() {
  generation++;
  controller?.abort();
  controller = null;
  $('#doctor-run').disabled = false;
  $('#doctor-instance').disabled = false;
  updateSessionControls();
}

function dashboardFailure(status) {
  return status === 401 ? { code: 'sign_in_required', summary: 'The dashboard session has expired.', nextAction: 'Sign in again, then rerun the checks.' }
    : status === 403 ? { code: 'operator_required', summary: 'Your account cannot run connection probes.', nextAction: 'An operator or administrator must run these checks.' }
      : status === 409 ? { code: 'check_in_progress', summary: 'A diagnostic for this target is still running.', nextAction: 'Wait for the earlier probe to finish, then retry.' }
        : { code: 'dashboard_request_failed', summary: 'The browser could not complete the diagnostic request.', nextAction: 'Check dashboard availability, proxy routing, and the session. Inspect dashboard logs locally if it continues.' };
}

export async function runConnectionDoctor() {
  stopCheck();
  const current = generation;
  controller = new AbortController();
  const runController = controller;
  const signal = runController.signal;
  const instanceName = $('#doctor-instance').value || undefined;
  const serverId = targetServer;
  const includeSession = !!instanceName && !!serverId && $('#doctor-full-session').checked;
  const sessionMode = $('#doctor-session-mode').value;
  const startedAt = new Date().toISOString();
  let version;
  report = null;
  stages = new Map(stageLabels.map(([id, label]) => [id, { id, label, status: 'running', summary: 'Waiting for the check.' }]));
  const update = stage => {
    if (generation !== current) return;
    stages.set(stage.id, stage);
    renderStages();
  };
  const skipBackend = summary => {
    for (const [id, label] of stageLabels.slice(2)) update({ id, label, status: 'skipped', summary });
  };
  $('#doctor-run').disabled = true;
  $('#doctor-instance').disabled = true;
  $('#doctor-full-session').disabled = true;
  $('#doctor-session-mode').disabled = true;
  $('#doctor-copy').disabled = true;
  $('#doctor-report').textContent = '';
  $('#doctor-summary').textContent = 'Checking the connection path…';
  renderStages();
  let timeout;
  try {
    timeout = setTimeout(() => runController.abort(), includeSession ? 50000 : 35000);
    const httpStarted = Date.now();
    const response = await fetch('/api/connection-diagnostics/websocket-ticket', { method: 'POST', signal });
    if (!response.ok) throw Object.assign(new Error('Dashboard request failed'), { status: response.status });
    const data = await response.json();
    if (!/^[a-f0-9]{48}$/.test(data.ticket || '')) throw new Error('Invalid diagnostic ticket');
    version = data.version;
    update({ id: 'dashboard-http', label: stageLabels[0][1], status: 'passed', checkedAt: new Date().toISOString(),
      durationMs: Date.now() - httpStarted, summary: 'A signed-in dashboard request succeeded and issued a one-time probe ticket.' });
    const websocketCheck = probeConsoleWebSocket({ origin: location.origin, ticket: data.ticket, signal }).then(stage => { update(stage); return stage; });
    const backendCheck = (async () => {
      if (!serverId) { skipBackend('Select an Incus server in the sidebar to include server and guest checks.'); return; }
      try {
        const result = await fetch(`/api/servers/${encodeURIComponent(serverId)}/connection-diagnostics`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ instanceName }), signal,
        });
        if (!result.ok) throw Object.assign(new Error('Diagnostic request failed'), { status: result.status });
        const backend = await result.json();
        const validStatuses = ['passed', 'failed', 'warning', 'skipped'];
        if (backend.schemaVersion !== 1 || !Array.isArray(backend.stages) || backend.stages.length !== 5
          || new Set(backend.stages.map(stage => stage.id)).size !== 5
          || backend.stages.some(stage => !stageLabels.slice(2).some(([id]) => id === stage.id) || !validStatuses.includes(stage.status))) {
          throw new Error('Invalid diagnostic report');
        }
        for (const stage of backend.stages) {
          if (includeSession && stage.id === 'interactive-console') continue;
          update(stage);
        }
      } catch (error) {
        if (generation !== current) return;
        skipBackend('The dashboard could not complete the server-side checks.');
        const failure = signal.aborted ? { code: 'diagnostic_timeout', summary: 'The diagnostic request timed out.', nextAction: 'Check server responsiveness and retry after the earlier probe finishes.' } : dashboardFailure(error.status);
        update({ id: 'incus-api', label: stageLabels[2][1], status: error.status === 409 ? 'warning' : 'failed', ...failure });
      }
    })();
    const [browserResult] = await Promise.all([websocketCheck, backendCheck]);
    if (generation !== current) return;
    if (includeSession) {
      const base = { id: 'interactive-console', label: 'Interactive console session' };
      if (browserResult.status !== 'passed' || !['incus-api', 'incus-auth', 'instance'].every(id => stages.get(id)?.status === 'passed')) {
        update({ ...base, status: 'skipped', summary: 'Browser WebSocket, Incus authorization, and running-instance checks must pass before opening a temporary console.' });
      } else {
        update({ ...base, status: 'running', summary: 'Opening temporary console data and control connections…' });
        try {
          const response = await fetch(`/api/servers/${encodeURIComponent(serverId)}/instances/${encodeURIComponent(instanceName)}/console-diagnostic-ticket`, {
            method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: sessionMode }), signal,
          });
          const session = await response.json();
          if (!response.ok) {
            const limited = ['console_session_busy', 'instance_not_running', 'shell_probe_unsupported'].includes(session.code);
            update({ ...base, status: limited ? 'warning' : 'failed', code: limited ? session.code : 'console_session_unavailable',
              summary: session.code === 'console_session_busy' ? 'An active dashboard console or diagnostic uses this instance.'
                : session.code === 'shell_probe_unsupported' ? 'The shell-session probe requires a POSIX shell and stty.'
                  : session.code === 'instance_not_running' ? 'The instance is no longer running.' : 'A temporary console-session ticket could not be issued.',
              nextAction: session.code === 'console_session_busy' ? 'Close the active dashboard console and retry. No session was interrupted.'
                : 'Review the target state and console mode. Serial mode does not type into the guest and reports a limited result.' });
          } else if (!/^[a-f0-9]{48}$/.test(session.ticket || '')) {
            throw new Error('Invalid diagnostic ticket');
          } else update(await probeInteractiveConsole({ origin: location.origin, ticket: session.ticket, nonce: session.nonce, signal }));
        } catch {
          update({ ...base, status: signal.aborted ? 'skipped' : 'failed', code: 'console_session_unavailable',
            summary: signal.aborted ? 'The session test was cancelled or timed out.' : 'The optional console-session check could not complete.',
            nextAction: 'Close active consoles, review the other checks, and retry.' });
        }
      }
    }
  } catch (error) {
    if (generation !== current) return;
    update({ id: 'dashboard-http', label: stageLabels[0][1], status: 'failed', ...dashboardFailure(error.status) });
    update({ id: 'browser-websocket', label: stageLabels[1][1], status: 'skipped', summary: 'Dashboard access must succeed before a WebSocket probe can be authorized.' });
    skipBackend('Dashboard access must succeed before the server-side checks can run.');
  } finally {
    clearTimeout(timeout);
    if (generation === current) {
      report = { startedAt, completedAt: new Date().toISOString(), version, stages: [...stages.values()] };
      const failures = report.stages.filter(stage => stage.status === 'failed').length;
      const warnings = report.stages.filter(stage => stage.status === 'warning').length;
      $('#doctor-summary').textContent = failures ? `${failures} check${failures === 1 ? '' : 's'} failed. Follow the next actions below.`
        : warnings ? 'Checks completed with items needing attention. Review the evidence below.'
          : 'No failure detected in the checks performed. Untested steps are marked below.';
      $('#doctor-checked-at').textContent = `Checked ${new Date(report.completedAt).toLocaleString()}`;
      $('#doctor-report').textContent = formatConnectionReport(report);
      $('#doctor-copy').disabled = false;
      $('#doctor-run').disabled = false;
      $('#doctor-instance').disabled = false;
      updateSessionControls();
      controller = null;
    }
  }
}

export function openConnectionDoctor({ instanceName, serverId = appState.currentServer, consoleMode = 'auto', reason } = {}) {
  stopCheck();
  targetServer = serverId;
  const server = appState.servers.find(item => item.id === targetServer);
  $('#doctor-target').textContent = server ? `Server: ${server.name}` : targetServer ? 'Selected server' : 'No Incus server selected. Browser and proxy checks are still available.';
  const select = $('#doctor-instance');
  select.replaceChildren();
  const serverOnly = document.createElement('option'); serverOnly.value = ''; serverOnly.textContent = 'Server checks only'; select.append(serverOnly);
  const names = new Set((targetServer === appState.currentServer ? appState.currentInstances : []).map(item => item.name));
  if (instanceName) names.add(instanceName);
  for (const name of [...names].sort()) {
    const option = document.createElement('option'); option.value = name; option.textContent = name; select.append(option);
  }
  select.value = instanceName || '';
  $('#doctor-full-session').checked = false;
  $('#doctor-session-mode').value = ['auto', 'shell', 'serial'].includes(consoleMode) ? consoleMode : 'auto';
  updateSessionControls();
  report = null;
  stages = new Map();
  $('#doctor-copy').disabled = true;
  $('#doctor-report').textContent = '';
  $('#doctor-checked-at').textContent = '';
  $('#doctor-summary').textContent = reason === 'server-added' ? 'Server added. Run the connection checks to verify this setup.'
    : reason === 'console-failure' ? 'Run the checks to find why this console could not stay connected.'
      : 'Run the checks to find which part of the connection needs attention.';
  renderStages();
  const dialog = $('#connection-doctor-dialog');
  if (!dialog.open) dialog.showModal();
}

export function wireConnectionDoctor() {
  $('#nav-connection-doctor')?.addEventListener('click', () => openConnectionDoctor());
  $('#doctor-run').addEventListener('click', runConnectionDoctor);
  $('#doctor-instance').addEventListener('change', () => { updateSessionControls(); clearResults(); });
  $('#doctor-full-session').addEventListener('change', () => { updateSessionControls(); clearResults(); });
  $('#doctor-session-mode').addEventListener('change', clearResults);
  $('#doctor-close').addEventListener('click', () => $('#connection-doctor-dialog').close());
  $('#connection-doctor-dialog').addEventListener('close', stopCheck);
  $('#doctor-copy').addEventListener('click', async () => {
    if (!report) return;
    try { await navigator.clipboard.writeText(formatConnectionReport(report)); }
    catch { await alertDialog('Clipboard access is unavailable. Expand the redacted report below and copy its text.'); }
  });
}
