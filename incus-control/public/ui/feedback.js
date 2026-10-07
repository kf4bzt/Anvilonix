import { appState } from './state.js';
import { $ } from './core.js';
import { applyStatusPill, renderWorkloadCenterInsights } from './instances.js';
import { renderDrawerActivity } from './drawer.js';

export function toast(message, kind = 'info', title) {
  const region = $('#toast-region');
  if (!region) return;
  const item = document.createElement('div'); item.className = `toast ${kind}`;
  const icon = document.createElement('span'); icon.className = 'toast-icon'; icon.textContent = kind === 'success' ? '✓' : kind === 'error' ? '!' : 'i';
  const copy = document.createElement('div');
  const heading = document.createElement('strong'); heading.textContent = title || (kind === 'error' ? 'Action failed' : kind === 'success' ? 'Complete' : 'Notice');
  const text = document.createElement('span'); text.textContent = message;
  copy.append(heading, text); item.append(icon, copy); region.append(item);
  setTimeout(() => item.remove(), 4200);
}

// --- Recent Events (session-local activity feed) -------------------------
export let eventsLog = [];
export function logEvent(text, kind = 'info') {
  eventsLog.unshift({ text, kind, ts: Date.now() });
  if (eventsLog.length > 20) eventsLog.length = 20;
  renderEvents();
  if (appState.selectedInstance) renderDrawerActivity();
  if (document.querySelector('.workspace main')?.classList.contains('workload-mode')) renderWorkloadCenterInsights();
}
export function renderEvents() {
  const list = $('#events-list');
  if (!list) return;
  list.innerHTML = '';
  if (!eventsLog.length) {
    const li = document.createElement('li'); li.className = 'events-empty'; li.textContent = 'No recent activity yet.';
    list.append(li); return;
  }
  for (const e of eventsLog) {
    const li = document.createElement('li'); li.className = 'event-item';
    const icon = document.createElement('span'); icon.className = `event-icon ${e.kind}`;
    icon.textContent = e.kind === 'error' ? '!' : e.kind === 'success' ? '✓' : '•';
    const body = document.createElement('div');
    const txt = document.createElement('span'); txt.className = 'event-text'; txt.textContent = e.text;
    const time = document.createElement('span'); time.className = 'event-time';
    time.textContent = new Date(e.ts).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    body.append(txt, time);
    li.append(icon, body);
    list.append(li);
  }
}

export function setDashboardLoading(loading) {
  $('#dashboard-loading')?.classList.toggle('hidden', !loading);
  if (loading) $('.instances-table-wrap')?.classList.add('hidden');
}

export function setInstanceBusy(name, busy = true) {
  const row = [...document.querySelectorAll('#instances-tbody tr')].find((el) => el.dataset.instanceName === name);
  row?.classList.toggle('is-busy', busy);
}

export const pendingInstanceActions = new Map();
export function pendingLabel(action) {
  if (action === 'start') return 'Starting…';
  if (action === 'stop') return 'Stopping…';
  if (action === 'restart') return 'Restarting…';
  return 'Working…';
}
function instanceRowByName(name) {
  return [...document.querySelectorAll('#instances-tbody tr')].find((el) => el.dataset.instanceName === name);
}
export function markInstancePending(name, action) {
  pendingInstanceActions.set(name, action);
  setInstanceBusy(name, true);
  const inst = appState.currentInstances.find((item) => item.name === name) || { name, status: '' };
  const pill = instanceRowByName(name)?.children[3]?.firstElementChild;
  if (pill) applyStatusPill(pill, inst);
}
export function clearInstancePending(name) {
  pendingInstanceActions.delete(name);
  setInstanceBusy(name, false);
  const inst = appState.currentInstances.find((item) => item.name === name);
  const pill = instanceRowByName(name)?.children[3]?.firstElementChild;
  if (inst && pill) applyStatusPill(pill, inst);
}
export function releaseFinishedPending() {
  for (const [name, action] of pendingInstanceActions) {
    if (action !== 'start' && action !== 'stop' && action !== 'restart') continue;
    const inst = appState.currentInstances.find((item) => item.name === name);
    if (!inst) continue;
    const settled = action === 'stop' ? inst.status !== 'Running' : inst.status === 'Running';
    if (!settled) continue;
    pendingInstanceActions.delete(name);
    setInstanceBusy(name, false);
  }
}
