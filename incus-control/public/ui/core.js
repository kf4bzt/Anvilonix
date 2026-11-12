export const $ = (s) => document.querySelector(s);
export const $$ = (s) => Array.from(document.querySelectorAll(s));
export const api = async (method, path, body, { signal } = {}) => {
  const res = await fetch(path, {
    method,
    headers: body ? { 'content-type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
    signal,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(json.error || `Request failed (HTTP ${res.status}). The server or proxy returned no JSON error details. Check the request in browser Network tools.`);
    if (json.actionPartial) error.actionPartial = true;
    if (json.proposalRetained) error.proposalRetained = true;
    if (typeof json.maintenanceRunId === 'string') error.maintenanceRunId = json.maintenanceRunId;
    throw error;
  }
  return json;
};

// localStorage can throw (private browsing, storage-access-blocked embeds, restrictive
// permissions policies) — a throw at module top-level would halt every subsequent line
// of this file from ever running, so every access goes through these.
export const storageGet = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
export const storageSet = (key, value) => { try { localStorage.setItem(key, value); } catch { /* best-effort */ } };

// In-app replacements for window.confirm/alert: native blocking dialogs are
// suppressed in some embedded/automated browser contexts (e.g. preview panes),
// which silently no-ops every destructive action gated behind confirm(). These
// use <dialog>.showModal(), which is not a blocking call and works everywhere.
export function confirmDialog(message, { title = 'Confirm', okLabel = 'Confirm', danger = true } = {}) {
  const dlg = $('#confirm-dialog');
  $('#confirm-dialog-title').textContent = title;
  $('#confirm-dialog-message').textContent = message;
  const okBtn = $('#confirm-dialog-ok');
  okBtn.textContent = okLabel;
  okBtn.classList.toggle('danger', danger);
  okBtn.classList.toggle('primary', !danger);
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok'), { once: true });
  });
}

export function alertDialog(message, { title = 'Notice' } = {}) {
  const dlg = $('#alert-dialog');
  $('#alert-dialog-title').textContent = title;
  $('#alert-dialog-message').textContent = message;
  dlg.showModal();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(), { once: true });
  });
}

export function promptDialog(message, { title = 'Enter a value', type = 'text', value = '' } = {}) {
  const dlg = $('#prompt-dialog');
  $('#prompt-dialog-title').textContent = message || title;
  const input = $('#prompt-dialog-input');
  input.type = type;
  input.value = value;
  dlg.showModal();
  input.focus();
  return new Promise((resolve) => {
    dlg.addEventListener('close', () => resolve(dlg.returnValue === 'ok' ? input.value : null), { once: true });
  });
}

export function fmtBytes(n) {
  n = Number(n) || 0;
  if (n <= 0) return '0';
  const u = ['B', 'KiB', 'MiB', 'GiB', 'TiB']; let i = 0; let v = n;
  while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${u[i]}`;
}

export function fmtDate(iso) { if (!iso) return ''; const d = new Date(iso); return isNaN(d.getTime()) ? iso : d.toLocaleString(); }

export function cell(text) { const td = document.createElement('td'); td.textContent = text || ''; return td; }
export function useBtn(label, fn) { const b = document.createElement('button'); b.className = 'act'; b.textContent = label; b.onclick = fn; return b; }
export function escapeHtml(value) { return String(value ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

export function wireCore() {
  $('#confirm-dialog-ok').addEventListener('click', () => $('#confirm-dialog').close('ok'));
  $('#confirm-dialog-cancel').addEventListener('click', () => $('#confirm-dialog').close('cancel'));
  $('#alert-dialog-ok').addEventListener('click', () => $('#alert-dialog').close());
  $('#prompt-dialog-cancel').addEventListener('click', () => $('#prompt-dialog').close('cancel'));
}
