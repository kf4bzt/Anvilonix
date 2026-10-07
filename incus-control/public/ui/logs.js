import { appState } from './state.js';
import { $, alertDialog, api } from './core.js';

// eslint-disable-next-line no-control-regex -- strips ANSI escape codes from log output
export const cleanLog = (s) => String(s).replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').replace(/\r\n?/g, '\n');

// Shared by the main Logs dialog and the drawer's compact log view, so both
// present the same contextual, per-instance-type tabs.
export function pickDefaultLogTab(tabs, status) {
  if (!Array.isArray(tabs) || tabs.length <= 1) return (tabs && tabs[0] && tabs[0].source) || 'console';
  const isFailureState = status === 'Stopped' || status === 'Error';
  if (isFailureState) {
    const nonConsole = tabs.find((t) => t.source !== 'console');
    if (nonConsole) return nonConsole.source;
  }
  return 'console';
}

export function renderLogTabs(container, tabs, activeSource, onSelect) {
  container.replaceChildren();
  for (const t of tabs) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `tab${t.source === activeSource ? ' active' : ''}`;
    btn.textContent = t.label;
    btn.dataset.source = t.source;
    btn.addEventListener('click', () => onSelect(t.source));
    container.append(btn);
  }
}

export async function openLogs(inst) {
  const name = inst.name;
  appState.logsInstance = name;
  appState.logsAccum = '';
  $('#logs-title').textContent = `Logs — ${name}`;
  $('#logs-content').textContent = 'Loading…';
  $('#logs-explain').classList.toggle('hidden', !appState.assistantEnabled);
  $('#logs-explain-note').classList.toggle('hidden', !appState.assistantEnabled);
  $('#logs-explanation').classList.add('hidden');
  $('#logs-dialog').showModal();
  appState.logsTabs = [{ source: 'console', label: 'Console output' }];
  try {
    const r = await api('GET', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(name)}/logs`);
    if (Array.isArray(r.tabs) && r.tabs.length) appState.logsTabs = r.tabs;
  } catch { /* fall back to the single console tab */ }
  appState.logsActiveSource = pickDefaultLogTab(appState.logsTabs, inst.status);
  renderLogTabs($('#logs-tabs'), appState.logsTabs, appState.logsActiveSource, selectLogTab);
  await loadLogs();
}

// Switching tabs starts a fresh view (console accumulation resets).
function selectLogTab(source) {
  appState.logsActiveSource = source;
  renderLogTabs($('#logs-tabs'), appState.logsTabs, appState.logsActiveSource, selectLogTab);
  stopFollow();
  appState.logsAccum = '';
  loadLogs();
}

export async function loadLogs() {
  const source = appState.logsActiveSource || 'console';
  const el = $('#logs-content');
  try {
    const r = await api('GET', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(appState.logsInstance)}/logs/${encodeURIComponent(source)}`);
    const text = cleanLog(r.content || '');
    if (source === 'console') {
      // The console read drains Incus's ring buffer; accumulate so Refresh appends new output instead of blanking.
      if (text.trim()) appState.logsAccum += text;
      el.textContent = appState.logsAccum.trim()
        ? appState.logsAccum
        : '(no buffered console output — new output from a running instance appears here; click Refresh. Stopped instances keep no console buffer.)';
    } else {
      el.textContent = text.trim() ? text : '(empty)';
    }
    el.scrollTop = el.scrollHeight;
  } catch (e) { el.textContent = `Error: ${e.message}`; }
  $('#logs-follow-btn').classList.toggle('hidden', source !== 'console');
}

export function stopFollow() {
  if (appState.logsWs) { try { appState.logsWs.close(); } catch { /* ignore */ } appState.logsWs = null; }
  const btn = $('#logs-follow-btn');
  if (btn) btn.textContent = 'Follow (live)';
}

export async function toggleFollow() {
  if (appState.logsWs) { stopFollow(); return; }
  if (appState.followConnecting) return;
  appState.followConnecting = true;
  let ticket;
  try { ({ ticket } = await api('POST', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(appState.logsInstance)}/logs/follow`)); }
  catch (e) { appState.followConnecting = false; await alertDialog(e.message); return; }
  if (!$('#logs-dialog').open) { appState.followConnecting = false; return; } // dialog closed during the await
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/logs-follow?ticket=${ticket}`);
  ws.binaryType = 'arraybuffer';
  appState.logsWs = ws;
  appState.followConnecting = false;
  $('#logs-follow-btn').textContent = 'Stop';
  const dec = new TextDecoder();
  ws.onmessage = (e) => {
    if (appState.logsWs !== ws) return; // stale socket
    appState.logsAccum += cleanLog(dec.decode(new Uint8Array(e.data)));
    const el = $('#logs-content');
    el.textContent = appState.logsAccum;
    el.scrollTop = el.scrollHeight;
  };
  ws.onclose = () => { if (appState.logsWs === ws) { appState.logsWs = null; $('#logs-follow-btn').textContent = 'Follow (live)'; } };
  ws.onerror = () => { /* onclose fires next */ };
}
