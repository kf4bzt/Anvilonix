import { reviewMaintenanceAction } from './maintenanceActionReview.js';
import { openConnectionDoctor } from './connectionDoctor.js';
import { chooseBackupDestination } from '../backupDestination.js';
import { appState } from './state.js';
import { $, api, confirmDialog } from './core.js';
import { clearInstancePending, logEvent, markInstancePending, setInstanceBusy, toast } from './feedback.js';
import { createRecoveryPoint, openInstanceDrawer, setDrawerTab } from './drawer.js';
import { dashboardPoller } from './widgets.js';
import { openPorts } from './workloadPorts.js';
import { openLogs } from './logs.js';
import { openConfig } from './instanceConfig.js';
import { openMove } from './cluster.js';

export function closeRowMenu() {
  if (appState.openMenuEl) appState.openMenuEl.remove();
  appState.openMenuEl = null; appState.openMenuFor = null;
}
export function toggleRowMenu(inst, anchorBtn) {
  if (appState.openMenuFor === inst.name) { closeRowMenu(); return; }
  closeRowMenu();
  const running = inst.status === 'Running';
  const menu = document.createElement('div'); menu.className = 'row-menu';
  const item = (label, fn, cls) => {
    const b = document.createElement('button'); b.type = 'button'; if (cls) b.className = cls;
    b.textContent = label; b.addEventListener('click', () => { closeRowMenu(); fn(); });
    menu.append(b);
  };
  item(running ? '■ Stop' : '▶ Start', () => running ? openProtectedAction(inst.name, 'stop') : act(inst.name, 'start'));
  if (running) item('⌘ Console', () => openConsole(inst.name));
  item('↻ Restart', () => openProtectedAction(inst.name, 'restart'));
  item('Recovery Center', () => openInstanceDrawer(inst) || setDrawerTab('snapshots'));
  item('⤓ Create Backup', () => createAnvilonixBackup(inst.name));
  if (inst.category === 'oci' || inst.category === 'container' || inst.category === 'vm' || inst.status === 'Stopped') item('Ports', () => openPorts(inst.name));
  item('Logs', () => openLogs(inst));
  item('Configure', () => openConfig(inst.name));
  if (appState.clusterMembers.length) item('Migrate…', () => openMove([inst.name]));
  item('Delete', () => openProtectedAction(inst.name, 'delete'), 'danger');
  anchorBtn.parentElement.append(menu);
  appState.openMenuFor = inst.name; appState.openMenuEl = menu;
}
function protectedActionLabel(action) {
  return action === 'delete' ? 'Before deleting instance' : action === 'restart' ? 'Before restart' : action === 'stop' ? 'Before stopping instance' : 'Before change';
}
export async function openProtectedAction(name, action, { serverId = appState.currentServer } = {}) {
  if (serverId !== appState.currentServer) return;
  const review = ['stop', 'restart'].includes(action) ? await reviewMaintenanceAction({ serverId, nodeId: `inst:${encodeURIComponent(name)}`, action }) : null;
  if ((['stop', 'restart'].includes(action) && !review) || appState.currentServer !== serverId) return;
  appState.pendingProtectedAction = { name, action, serverId, review };
  $('#protected-action-title').textContent = `${action[0].toUpperCase()}${action.slice(1)} ${name}`;
  $('#protected-action-copy').textContent = `A recovery point gives you a known place to return to before this ${action} operation.`;
  $('#protected-action-label').value = protectedActionLabel(action);
  $('#protected-action-dialog').showModal();
}
export async function runProtectedAction(withRecovery) {
  const pending = appState.pendingProtectedAction;
  if (!pending) return;
  const primary = $('#protected-action-confirm');
  const anyway = $('#protected-action-anyway');
  primary.disabled = anyway.disabled = true;
  try {
    if (pending.serverId !== appState.currentServer) throw new Error('The selected environment changed. Close this confirmation and review the action again.');
    if (pending.review && Date.now() >= Date.parse(pending.review.expiresAt)) throw new Error('The impact review expired. Close this confirmation and review the action again.');
    if (withRecovery) {
      await createRecoveryPoint(pending.name, { purpose: 'maintenance', label: $('#protected-action-label').value.trim() || protectedActionLabel(pending.action), serverId: pending.serverId });
      toast('Recovery point created. Continuing operation…', 'success');
    }
    if (pending.serverId !== appState.currentServer) throw new Error('The selected environment changed after recovery creation. No maintenance action was sent.');
    $('#protected-action-dialog').close();
    appState.pendingProtectedAction = null;
    if (pending.action === 'delete') await del(pending.name, { confirmed: true });
    else await act(pending.name, pending.action, { serverId: pending.serverId, maintenanceReviewToken: pending.review?.reviewToken });
  } catch (e) { toast(e.message, 'error'); }
  finally { primary.disabled = anyway.disabled = false; }
}

export async function act(name, action, { serverId = appState.currentServer, maintenanceReviewToken } = {}) {
  markInstancePending(name, action);
  try {
    if (serverId !== appState.currentServer) throw new Error('The selected environment changed. Review this action again.');
    const result = await api('POST', `/api/servers/${encodeURIComponent(serverId)}/instances/${encodeURIComponent(name)}/action`, { action, ...(maintenanceReviewToken ? { maintenanceReviewToken } : {}) });
    const verb = action === 'start' ? 'started' : action === 'stop' ? 'stopped' : 'restarted';
    toast(result?.maintenanceRunId ? `${name}: request returned. State and services still need verification.` : `${name} ${action} request completed.`, 'success', result?.maintenanceRunId ? 'Request returned' : 'Instance updated');
    logEvent(result?.maintenanceRunId ? `${name}: reviewed ${action} request returned; verification pending.` : `Instance ${name} ${verb}`, 'success');
    await dashboardPoller.poke({ force: true });
    if (result?.maintenanceRunId && appState.currentServer === serverId) { await import('./maintenanceHistory.js').then(({ openMaintenanceRun }) => openMaintenanceRun(serverId, result.maintenanceRunId)).catch(() => toast('Follow-up is recorded under Topology → Maintenance history.', 'info')); }
  } catch (e) {
    toast(e.message, 'error');
    if (e.maintenanceRunId && appState.currentServer === serverId) { await import('./maintenanceHistory.js').then(({ openMaintenanceRun }) => openMaintenanceRun(serverId, e.maintenanceRunId)).catch(() => toast('Follow-up is recorded under Topology → Maintenance history.', 'info')); }
    logEvent(e.maintenanceRunId ? `${name}: ${action} request outcome needs review; follow-up recorded.` : `Failed to ${action} ${name}: ${e.message}`, 'error');
  } finally {
    clearInstancePending(name);
  }
}

// Triggers a real Anvilonix Backups export (off-source, and off-site too if
// the instance already has a schedule with a target) — distinct from the
// on-source "Recovery Center" snapshot above, which survives a bad config
// change but not a lost host or storage pool. Can run for a while on a large
// instance (same reasoning as Anvilonix's own "Back up now" button), so this
// just marks the row busy and reports via toast/log rather than blocking the UI.
async function createAnvilonixBackup(name) {
  const serverId = appState.currentServer;
  setInstanceBusy(name, true);
  try {
    const endpoint = `/api/servers/${serverId}/instances/${encodeURIComponent(name)}/anvilonix-backup`;
    const options = await api('GET', endpoint);
    const destination = await chooseBackupDestination(name, options);
    if (!destination) return;
    // Anvilonix's trigger endpoint responds as soon as the backup starts
    // (not once it finishes) — a large instance's export can run well past
    // any reverse proxy's timeout, so waiting for completion here would
    // just trade one false "failed" for another. The real outcome shows up
    // in Anvilonix's own run history / status feed shortly after.
    await api('POST', endpoint, { destination });
    toast(`Backup of ${name} started — check Anvilonix's run history for the result.`, 'success', 'Backup started');
    logEvent(`Backup started for ${name}`, 'success');
  } catch (e) {
    toast(e.message, 'error');
    logEvent(`Failed to start backup for ${name}: ${e.message}`, 'error');
  } finally {
    setInstanceBusy(name, false);
  }
}

async function del(name, { confirmed = false } = {}) {
  if (!confirmed && !(await confirmDialog(`Delete instance "${name}"? If it's running it will be stopped first. This cannot be undone.`))) return;
  setInstanceBusy(name, true);
  try {
    await api('DELETE', `/api/servers/${appState.currentServer}/instances/${name}`);
    toast(`${name} was deleted.`, 'success', 'Instance deleted');
    logEvent(`Instance ${name} deleted`, 'success');
    await dashboardPoller.poke({ force: true });
  } catch (e) {
    toast(e.message, 'error');
    logEvent(`Failed to delete ${name}: ${e.message}`, 'error');
    setInstanceBusy(name, false);
  }
}

let consoleRequestId = 0;

export async function openConsole(name, mode, serverId = appState.currentServer) {
  if (appState.consoleOpen) return;
  appState.consoleOpen = true;
  const requestId = ++consoleRequestId;
  const consoleServerId = serverId;
  const instance = appState.currentInstances.find(item => item.name === name)
    || (appState.selectedInstance?.name === name ? appState.selectedInstance : null);
  const isVm = instance?.type === 'virtual-machine' || instance?.category === 'vm';
  mode ||= isVm ? 'auto' : 'shell';
  const status = $('#console-status');
  status.textContent = 'Connecting…';
  $('#console-doctor-prompt').hidden = true;
  const dialog = $('#console-dialog');
  $('#console-title').textContent = `Console — ${name}`;
  const selector = $('#console-mode');
  selector.value = mode;
  const reconnect = () => { closeConsole(); return openConsole(name, selector.value, consoleServerId); };
  selector.onchange = reconnect;
  $('#console-reconnect').onclick = reconnect;
  const diagnose = () => openConnectionDoctor({ instanceName: name, serverId: consoleServerId, consoleMode: selector.value, reason: $('#console-doctor-prompt').hidden ? undefined : 'console-failure' });
  $('#console-diagnose').onclick = diagnose;
  $('#console-run-doctor').onclick = diagnose;
  const offerDoctor = () => { $('#console-doctor-prompt').hidden = false; };
  try {
    if (!dialog.open) dialog.showModal();
    const term = new Terminal({ cursorBlink: true, fontFamily: 'monospace', fontSize: 13 });
    appState.term = term;
    const fitAddon = new FitAddon.FitAddon();
    appState.fitAddon = fitAddon;
    term.loadAddon(fitAddon);
    term.open($('#term'));
    fitAddon.fit();
    const { ticket } = await api('POST', `/api/servers/${encodeURIComponent(consoleServerId)}/instances/${encodeURIComponent(name)}/console`, { mode });
    if (requestId !== consoleRequestId) return;
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const socket = new WebSocket(`${proto}://${location.host}/console?ticket=${encodeURIComponent(ticket)}`);
    appState.consoleWs = socket;
    socket.binaryType = 'arraybuffer';
    const enc = new TextEncoder();
    term.onData(data => { if (socket.readyState === WebSocket.OPEN) socket.send(enc.encode(data)); });
    socket.onopen = () => { if (requestId === consoleRequestId) sendConsoleResize(); };
    socket.onmessage = event => {
      if (requestId !== consoleRequestId) return;
      if (typeof event.data === 'string') {
        let message;
        try { message = JSON.parse(event.data); } catch { return; }
        if (message.type === 'ready') {
          $('#console-doctor-prompt').hidden = true;
          status.textContent = message.mode === 'serial'
            ? `${message.fallback ? 'Guest shell unavailable. ' : ''}Serial console connected. Press Enter for a login prompt.`
            : 'Shell connected.';
          sendConsoleResize();
          term.focus();
        }
      } else term.write(new Uint8Array(event.data));
    };
    socket.onerror = () => {
      if (requestId === consoleRequestId) {
        status.textContent = 'Console connection failed. Run Connection Doctor to locate the failed step.';
        offerDoctor();
      }
    };
    socket.onclose = event => {
      if (requestId !== consoleRequestId) return;
      status.textContent = event.reason ? `Console disconnected: ${event.reason}`
        : event.code === 1006 ? 'Console connection lost. Check the server and gateway, then reconnect.' : 'Console disconnected. Select Reconnect to try again.';
      if (event.code !== 1000) offerDoctor();
      term.write('\r\n[connection closed]\r\n');
    };
    window.addEventListener('resize', sendConsoleResize);
  } catch (error) {
    if (requestId !== consoleRequestId) return;
    closeConsole();
    status.textContent = `Unable to open console: ${error.message}`;
    offerDoctor();
  }
}

function sendConsoleResize() {
  if (!appState.fitAddon || !appState.term) return;
  appState.fitAddon.fit();
  if (appState.consoleWs && appState.consoleWs.readyState === WebSocket.OPEN) {
    appState.consoleWs.send(JSON.stringify({ resize: { cols: appState.term.cols, rows: appState.term.rows } }));
  }
}

// Single cleanup path — fires on the dialog's 'close' event, so Escape-key
// dismissal cleans up too (not just the Close button). Idempotent.
export function closeConsole() {
  consoleRequestId++;
  $('#console-doctor-prompt').hidden = true;
  window.removeEventListener('resize', sendConsoleResize);
  if (appState.consoleWs) { try { appState.consoleWs.close(); } catch { /* ignore */ } appState.consoleWs = null; }
  if (appState.term) { try { appState.term.dispose(); } catch { /* ignore */ } appState.term = null; }
  appState.fitAddon = null;
  appState.consoleOpen = false;
}

export function wireActions() {
  document.addEventListener('click', (e) => {
    if (appState.openMenuEl && !appState.openMenuEl.contains(e.target) && !e.target.closest('.row-menu-btn')) closeRowMenu();
  });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeRowMenu(); });
}
