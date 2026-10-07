import { appState } from './state.js';
import { $, api } from './core.js';
import { selectedInstances } from './state.js';
import { clearInstancePending, logEvent, markInstancePending, toast } from './feedback.js';
import { dashboardPoller } from './widgets.js';
import { openMove } from './cluster.js';

export function updateBulkBar() {
  const bar = $('#bulk-bar'); if (!bar) return;
  const n = selectedInstances.size;
  bar.classList.toggle('hidden', n === 0);
  const count = $('#bulk-count'); if (count) count.textContent = `${n} selected`;
}

export function summarizeBulkResults(results) {
  const ok = results.filter((r) => r.ok).length;
  const failed = results.filter((r) => !r.ok);
  let message = `${ok} succeeded`;
  if (failed.length) message += ` · ${failed.length} failed: ${failed.map((r) => r.name).join(', ')}`;
  return { ok, failed: failed.length, message };
}

async function applyBulk(action, names) {
  const bulkName = `bulk-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`;
  const results = new Array(names.length);
  let cursor = 0;
  const statusAction = action === 'start' || action === 'stop' || action === 'restart';
  const runOne = async () => {
    while (cursor < names.length) {
      const index = cursor;
      cursor += 1;
      const name = names[index];
      if (statusAction) markInstancePending(name, action);
      try {
        if (action === 'delete') await api('DELETE', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(name)}`);
        else if (action === 'snapshot') await api('POST', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(name)}/snapshots`, { name: bulkName });
        else await api('POST', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(name)}/action`, { action });
        results[index] = { name, ok: true };
      } catch (e) {
        results[index] = { name, ok: false, error: e.message };
        logEvent(`Bulk ${action} failed for ${name}: ${e.message}`, 'error');
        clearInstancePending(name);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(4, names.length) }, () => runOne()));
  const summary = summarizeBulkResults(results);
  toast(summary.message, summary.failed ? 'error' : 'success', 'Bulk action');
  logEvent(`Bulk ${action}: ${summary.message}`, summary.failed ? 'error' : 'success');
  selectedInstances.clear();
  const selectAll = $('#select-all-instances'); if (selectAll) selectAll.checked = false;
  await dashboardPoller.poke({ force: true });
  updateBulkBar();
}

function openBulkConfirm(action, names) {
  const verb = action === 'delete' ? 'Delete' : action === 'stop' ? 'Stop' : 'Restart';
  $('#bulk-confirm-title').textContent = `${verb} ${names.length} instance${names.length === 1 ? '' : 's'}?`;
  $('#bulk-confirm-msg').textContent = action === 'delete' ? 'This is irreversible.' : '';
  const list = $('#bulk-confirm-list'); list.innerHTML = '';
  names.forEach((n) => { const li = document.createElement('li'); li.textContent = n; list.append(li); });
  const needsType = action === 'delete';
  $('#bulk-confirm-type-row').classList.toggle('hidden', !needsType);
  $('#bulk-confirm-count').textContent = String(names.length);
  const input = $('#bulk-confirm-input'); const go = $('#bulk-confirm-go');
  input.value = ''; go.textContent = verb; go.disabled = needsType;
  input.oninput = () => { go.disabled = input.value.trim() !== String(names.length); };
  go.onclick = () => { $('#bulk-confirm-dialog').close(); applyBulk(action, names); };
  $('#bulk-confirm-cancel').onclick = () => $('#bulk-confirm-dialog').close();
  $('#bulk-confirm-dialog').showModal();
}

export function runBulk(action) {
  const names = [...selectedInstances];
  if (!names.length) return;
  if (action === 'start' || action === 'snapshot') applyBulk(action, names);
  // "move" opens the target-member picker dialog directly — that dialog (with its
  // instance list, Ceph-health gate, and Cancel/Migrate buttons) already IS the
  // confirmation step, so it doesn't go through the generic typed-confirm dialog the way
  // stop/restart/delete do.
  else if (action === 'move') openMove(names);
  else openBulkConfirm(action, names);
}
