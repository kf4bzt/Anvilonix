import { cloudInitPreset } from '../cloudInitPresets.js';
import { appState } from './state.js';
import { $, api, cell, confirmDialog, escapeHtml, fmtDate, promptDialog, useBtn } from './core.js';
import { logEvent, toast } from './feedback.js';
import { dashboardPoller } from './widgets.js';
import { applySourceMode, collectPorts, createImageSelector, portRow } from './workloadPorts.js';
import { applySuggestedCreateName, updateCreateReview } from './centers.js';
import { openExplainDialog } from './explain.js';

export async function applyTemplate(spec) {
  if (spec.imageFingerprint) {
    appState.selectedImage = { kind: 'local', fingerprint: spec.imageFingerprint, type: spec.type };
    $('#create-image-summary').textContent = `Image from template (local fingerprint ${spec.imageFingerprint.slice(0, 12)}…)`;
    $('#c-type').value = spec.type;
  } else if (spec.protocol === 'oci') {
    appState.selectedImage = null;
    $('#c-source').value = 'oci';
    $('#c-image').value = spec.image || '';
    $('#c-registry').value = spec.imageServer || '';
    $('#c-type').value = 'container';
  } else {
    appState.selectedImage = null;
    $('#c-source').value = 'linux';
    $('#c-image').value = spec.image || '';
    $('#c-type').value = spec.type || 'container';
  }
  $('#c-cpu').value = spec.cpu || '';
  $('#c-mem').value = spec.memory || '';
  $('#c-disk').value = spec.disk || '';
  $('#c-pool').value = spec.pool || '';
  $('#c-ci-userdata').value = spec.cloudInitUserData || '';
  $('#c-ci-vendordata').value = spec.cloudInitVendorData || '';
  $('#c-ci-networkconfig').value = spec.cloudInitNetworkConfig || '';
  $('#c-start').checked = spec.start !== false;
  applySourceMode();
  if ((spec.ports || []).length > 0) {
    $('#c-ports').replaceChildren();
    for (const p of spec.ports) {
      const row = portRow();
      row.querySelector('.port-host').value = p.host;
      row.querySelector('.port-container').value = p.container;
      row.querySelector('.port-proto').value = p.protocol;
      $('#c-ports').append(row);
    }
    $('#c-ports-section').classList.remove('hidden');
  }
  updateCreateReview();
  for (const checkbox of document.querySelectorAll('#c-profiles input[type="checkbox"]')) {
    checkbox.checked = (spec.profiles || []).includes(checkbox.value);
  }
  if (spec.network && [...document.querySelectorAll('#c-network option')].some((o) => o.value === spec.network)) {
    $('#c-network').value = spec.network;
  }
  if (!$('#c-target-row').classList.contains('hidden') && spec.target && [...document.querySelectorAll('#c-target option')].some((o) => o.value === spec.target)) {
    $('#c-target').value = spec.target;
  }
}
export async function populateCreateOptions() {
  const profBox = $('#c-profiles'); const netSel = $('#c-network');
  profBox.replaceChildren(); netSel.replaceChildren();
  const blank = document.createElement('option'); blank.value = ''; blank.textContent = '(from profile)'; netSel.append(blank);
  const poolSel = $('#c-pool');
  poolSel.innerHTML = '<option value="">Loading storage pools…</option>';
  let res;
  try { res = await api('GET', `/api/servers/${appState.currentServer}/resources`); }
  catch (error) { poolSel.innerHTML = '<option value="">Storage pools unavailable</option>'; $('#create-error').textContent = error.message; return; }
  poolSel.innerHTML = '<option value="">Choose a storage pool</option>';
  for (const p of res.pools || []) {
    const option = document.createElement('option'); option.value = p.name;
    option.textContent = `${p.name} (${p.driver})${p.status === 'Created' ? '' : ' — '+p.status}`;
    option.disabled = p.status !== 'Created'; poolSel.append(option);
  }
  for (const p of (res.profiles || [])) {
    const label = document.createElement('label'); label.className = 'c-prof';
    const cb = document.createElement('input'); cb.type = 'checkbox'; cb.value = p.name; if (p.name === 'default') cb.checked = true;
    label.append(cb, document.createTextNode(' ' + p.name)); profBox.append(label);
  }
  for (const n of (res.networks || [])) {
    if (!(n.managed || n.type === 'bridge')) continue;
    const o = document.createElement('option'); o.value = n.name; o.textContent = n.name; netSel.append(o);
  }
  const targetRow = $('#c-target-row'); const targetSel = $('#c-target');
  // Fetched directly here (not from the shared clusterMembers global) so the picker shows
  // current load even if the human opens "+ New instance" without having visited the
  // Cluster view first — and so the load numbers are as fresh as possible at decision time.
  let members = [];
  try { const cluster = await api('GET', `/api/servers/${appState.currentServer}/cluster`); members = cluster.enabled ? (cluster.members || []) : []; } catch { members = []; }
  if (members.length) {
    targetSel.innerHTML = '<option value="auto">Auto (let Incus place it)</option>' + members.map((m) => {
      const memPct = m.memoryTotal ? Math.round((m.memoryUsed / m.memoryTotal) * 100) : null;
      const storagePct = m.storageTotal ? Math.round((m.storageUsed / m.storageTotal) * 100) : null;
      const load = memPct == null ? '' : ` — ${memPct}% mem${m.cpuThreads ? `, ${m.cpuThreads} threads` : ''}`;
      const storage = storagePct == null ? '' : `, ${storagePct}% storage`;
      // Cluster members are often physically different machines — a VM (host-passthrough
      // CPU) or a container (no emulation at all) can fail to start on a member whose real
      // CPU lacks whatever the workload needs, so surfacing the actual model here lets a
      // human pick a compatible member up front instead of finding out after it fails.
      const cpu = m.cpuModel ? ` — ${m.cpuModel}` : '';
      const unavailable = m.available ? '' : ' (unreachable)';
      // Same 85%/95% bands as the pressure alert rules' own defaults (see cluster card
      // color-coding) — flags a member that's already stressed before it's picked as a
      // placement target, not after the create fails or the new instance starves it further.
      const warn = storagePct != null && storagePct >= 85 ? ` ⚠ ${storagePct >= 95 ? 'critically' : ''} low on space` : '';
      return `<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)}${cpu}${load}${storage}${unavailable}${warn}</option>`;
    }).join('');
    targetRow.classList.remove('hidden');
  } else { targetRow.classList.add('hidden'); }
}
// Cloud-init snippet library — inserted into a user-data textarea via the "+ SSH key" /
// "+ Install packages" / etc buttons in each of the three cloud-init blocks (Create
// Instance, Profile editor, instance Config). One shared definition + one delegated click
// handler covers all three, matching their `data-ci-target`/`data-ci-snippet` attributes.
const CLOUD_INIT_SNIPPETS = {
  'ssh-key': 'ssh_authorized_keys:\n  - ssh-ed25519 AAAA... replace-with-your-public-key',
  packages: 'packages:\n  - htop',
  // passwd takes a HASHED password (crypt format), never plaintext — cloud-init's own
  // docs warn a plaintext password sitting in instance config is trivially crackable, and
  // that config is stored (and readable via the API/UI) in Incus indefinitely. lock_passwd
  // defaults to true (password login disabled) even with a hash set, so it must be
  // explicitly false to actually allow logging in with this password.
  user: "users:\n  - name: deploy\n    groups: sudo\n    shell: /bin/bash\n    sudo: ['ALL=(ALL) NOPASSWD:ALL']\n    ssh_authorized_keys:\n      - ssh-ed25519 AAAA... replace-with-your-public-key\n    # Optional password login — generate a hash with: mkpasswd --method=SHA-512 --rounds=4096\n    passwd: replace-with-a-password-hash-from-mkpasswd\n    lock_passwd: false",
  runcmd: 'runcmd:\n  - echo "hello from cloud-init"',
  hostname: 'hostname: my-host',
};
function collectCreateFields() {
  // Field-collection shared by the create-form submit handler and "Save as template":
  // everything about the current form state EXCEPT name and start (each caller adds those
  // in its own shape) so the two paths can't silently drift apart.
  const body = {
    type: $('#c-type').value,
    cpu: $('#c-cpu').value.trim() || undefined,
    memory: $('#c-mem').value.trim() || undefined,
    pool: $('#c-pool').value || undefined,
    disk: $('#c-disk').value.trim() || undefined,
    target: ($('#c-target-row').classList.contains('hidden') ? undefined : $('#c-target').value),
    cloudInitUserData: $('#c-ci-userdata').value.trim() || undefined,
    cloudInitVendorData: $('#c-ci-vendordata').value.trim() || undefined,
    cloudInitNetworkConfig: $('#c-ci-networkconfig').value.trim() || undefined,
  };
  if (appState.selectedImage && appState.selectedImage.kind === 'local') {
    body.imageFingerprint = appState.selectedImage.fingerprint;
    body.type = appState.selectedImage.type;
  } else if (appState.selectedImage && appState.selectedImage.kind === 'remote') {
    body.image = appState.selectedImage.alias;
    body.imageServer = appState.selectedImage.server;
    body.type = appState.selectedImage.type;
  } else if ($('#c-source').value === 'oci') {
    body.protocol = 'oci';
    body.image = $('#c-image').value.trim();
    body.imageServer = $('#c-registry').value.trim() || undefined;
    body.type = 'container';
  } else {
    body.image = $('#c-image').value.trim();
  }
  const ports = collectPorts();
  if (ports.length) body.ports = ports;
  const profiles = [...document.querySelectorAll('#c-profiles input:checked')].map((c) => c.value);
  if (profiles.length) body.profiles = profiles;
  if ($('#c-network').value) body.network = $('#c-network').value;
  return body;
}

export async function saveAsTemplate(spec) {
  const name = await promptDialog('Template name:');
  if (!name || !name.trim()) return;
  try {
    await api('POST', '/api/templates', { name: name.trim(), spec });
    toast(`Template "${name.trim()}" saved.`, 'success');
    await refreshCreateTemplateOptions();
  } catch (err) { toast(err.message, 'error'); }
}

function formatCreateSpecForGuidance(spec, name) {
  const lines = [];
  if (name) lines.push(`Proposed name: ${name}`);
  lines.push(`Workload type: ${spec.type || 'container'}`);
  if (spec.image) lines.push(`Image: ${spec.image}`);
  if (spec.imageFingerprint) lines.push(`Local image fingerprint: ${spec.imageFingerprint}`);
  if (spec.cpu) lines.push(`CPU: ${spec.cpu}`);
  if (spec.memory) lines.push(`Memory: ${spec.memory}`);
  if (spec.disk) lines.push(`Disk: ${spec.disk}`);
  if (spec.profiles?.length) lines.push(`Profiles: ${spec.profiles.join(', ')}`);
  if (spec.network) lines.push(`Network: ${spec.network}`);
  if (spec.ports?.length) lines.push(`Port forwards: ${spec.ports.map((p) => `${p.host}->${p.container}/${p.protocol}`).join(', ')}`);
  if (spec.target) lines.push(`Target cluster member: ${spec.target}`);
  return lines.join('\n');
}

async function refreshCreateTemplateOptions() {
  const templateSel = $('#c-template');
  if (!templateSel) return;
  const prev = templateSel.value;
  try {
    appState.createTemplates = await api('GET', '/api/templates');
    templateSel.innerHTML = '<option value="">— none —</option>';
    for (const t of appState.createTemplates) {
      const o = document.createElement('option');
      o.value = t.id; o.textContent = t.name;
      templateSel.append(o);
    }
    if (appState.createTemplates.some((t) => t.id === prev)) templateSel.value = prev;
  } catch { /* leave options as-is */ }
}

async function loadTemplatesList() {
  $('#templates-status').textContent = '';
  try {
    const templates = await api('GET', '/api/templates');
    renderTemplatesList(templates);
  } catch (e) { $('#templates-status').textContent = e.message; }
}

function renderTemplatesList(templates) {
  const tbody = $('#templates-table tbody');
  tbody.innerHTML = '';
  for (const t of templates) {
    const tr = document.createElement('tr');
    tr.append(cell(t.name), cell(t.createdBy || ''), cell(fmtDate(t.createdAt)));
    const td = document.createElement('td');
    td.append(useBtn('Rename', () => renameTemplate(t)));
    td.append(useBtn('Delete', () => deleteTemplate(t)));
    tr.append(td);
    tbody.append(tr);
  }
}

async function renameTemplate(t) {
  const name = await promptDialog(`New name for template "${t.name}":`, { value: t.name });
  if (!name || !name.trim()) return;
  try {
    await api('PUT', `/api/templates/${encodeURIComponent(t.id)}`, { name: name.trim() });
    toast('Template renamed.', 'success');
    await loadTemplatesList();
    await refreshCreateTemplateOptions();
  } catch (e) { toast(e.message, 'error'); }
}

async function deleteTemplate(t) {
  if (!(await confirmDialog(`Delete template "${t.name}"?`))) return;
  try {
    await api('DELETE', `/api/templates/${encodeURIComponent(t.id)}`);
    toast('Template deleted.', 'success');
    await loadTemplatesList();
    await refreshCreateTemplateOptions();
  } catch (e) { toast(e.message, 'error'); }
}

export function wireCreate() {
  $('#c-source').addEventListener('change', () => {
    if ($('#c-source').value === 'oci') appState.selectedImage = null;
    applySourceMode();
  });
  $('#c-ci-generate').addEventListener('click', () => {
    const status = $('#c-ci-preset-status');
    try {
      if ($('#c-source').value === 'oci') throw Error('Account templates are for Linux images, not Docker/OCI images.');
      if (appState.selectedImage?.kind === 'local' || !$('#c-image').value.split('/').includes('cloud')) throw Error('Choose a (cloud) image version before generating this template.');
      if ($('#c-ci-userdata').value.trim()) throw Error('User-data already contains YAML. Clear that field first if you want to replace it with a template.');
      $('#c-ci-userdata').value = cloudInitPreset({ family: $('#c-ci-preset').value, username: $('#c-ci-username').value.trim(), password: $('#c-ci-password').value, sshKey: $('#c-ci-key').value.trim() });
      $('#c-ci-password').value = '';
      status.textContent = 'Cloud-init generated below. Review it before creating the instance.';
    } catch (error) { status.textContent = error.message; }
  });
  $('#c-name').addEventListener('input', () => { appState.createNameWasEdited = true; $('#c-name-hint').textContent = 'Custom name selected. It will still be validated when launched.'; updateCreateReview(); });
  $('#c-name-regenerate').addEventListener('click', () => applySuggestedCreateName({ force: true, next: true }));
  $('#c-image').addEventListener('input', updateCreateReview);
  $('#c-type').addEventListener('change', () => { createImageSelector.refresh(); updateCreateReview(); });
  $('#c-add-port').addEventListener('click', () => $('#c-ports').append(portRow()));
  $('#c-cancel').addEventListener('click', () => { appState.selectedImage = null; $('#create-dialog').close(); });
  document.addEventListener('click', (e) => {
    const btn = e.target.closest?.('[data-ci-snippet]');
    if (!btn) return;
    const textarea = $(`#${btn.dataset.ciTarget}`);
    const snippet = CLOUD_INIT_SNIPPETS[btn.dataset.ciSnippet];
    if (!textarea || !snippet) return;
    const current = textarea.value;
    // An empty field needs the #cloud-config header cloud-init requires to even parse
    // user-data; a field that already has content just gets the new block appended below
    // it — this is plain text insertion, not a semantic YAML merge (no YAML parser in this
    // app), so multiple snippets touching the SAME top-level key (e.g. two "packages:"
    // blocks) need the human to merge them by hand afterward.
    textarea.value = current.trim() ? `${current.replace(/\n*$/, '')}\n\n${snippet}\n` : `#cloud-config\n${snippet}\n`;
    textarea.focus();
    textarea.setSelectionRange(textarea.value.length, textarea.value.length);
  });
  $('#create-form').addEventListener('submit', async (e) => {
    if (e.submitter && e.submitter.value === 'cancel') { appState.selectedImage = null; return; }
    e.preventDefault();
    if (appState.createPending) return;
    if ($('#c-ci-userdata').value.trim() && $('#c-source').value === 'linux' && !$('#c-image-manual').checked && appState.selectedImage?.kind !== 'local' && !$('#c-image').value.split('/').includes('cloud')) {
      $('#create-error').textContent = 'Cloud-init user-data requires a (cloud) image version. Choose one from the Version dropdown.';
      return;
    }
    if (!createImageSelector.valid()) { $('#create-error').textContent = 'Choose an operating system and version before creating the instance.'; return; }
    appState.createPending = true;
    $('#create-error').textContent = '';
    const submit = e.submitter; if (submit) submit.disabled = true;
    try {
      const body = { name: $('#c-name').value.trim(), ...collectCreateFields() };
      await api('POST', `/api/servers/${appState.currentServer}/instances`, { ...body, start: $('#c-start').checked });
      $('#create-dialog').close();
      logEvent(`${body.type === 'virtual-machine' ? 'Virtual machine' : 'Container'} ${body.name} ${$('#c-start').checked ? 'launched' : 'created'}`, 'success');
      toast(`${body.name} is ${$('#c-start').checked ? 'starting' : 'ready'}.`, 'success', $('#c-start').checked ? 'Workload launched' : 'Workload created');
      appState.selectedImage = null;
      await dashboardPoller.poke({ force: true });
    } catch (err) { $('#create-error').textContent = err.message; }
    finally { appState.createPending = false; if (submit) submit.disabled = false; }
  });

  $('#c-save-template').addEventListener('click', async () => {
    const spec = { ...collectCreateFields(), start: $('#c-start').checked };
    await saveAsTemplate(spec);
  });

  $('#c-suggest')?.addEventListener('click', () => {
    const name = $('#c-name').value.trim();
    const spec = collectCreateFields();
    openExplainDialog(formatCreateSpecForGuidance(spec, name), 'createInstance', name || 'New instance');
  });

  $('#manage-templates').addEventListener('click', () => { $('#templates-dialog').showModal(); loadTemplatesList(); });
  $('#templates-close').addEventListener('click', () => $('#templates-dialog').close());
}
