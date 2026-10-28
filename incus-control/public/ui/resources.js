import { appState } from './state.js';
import { $, alertDialog, api, cell, confirmDialog, escapeHtml, useBtn } from './core.js';
import { barEl } from './widgets.js';
import { loadResourceCenter } from './centers.js';

export async function openResources(tab = 'networks') {
  if (!appState.currentServer) { alertDialog('Select a server first.'); return; }
  appState.rtab = tab; setRtab();
  $('#resources-dialog').showModal();
  $('#resources-status').textContent = 'Loading…';
  try { appState.resourcesData = await api('GET', `/api/servers/${appState.currentServer}/resources`); $('#resources-status').textContent = ''; }
  catch (e) { $('#resources-status').textContent = `Error: ${e.message}`; appState.resourcesData = { networks: [], pools: [], profiles: [] }; }
  if (tab === 'forwards') {
    // Forwards tab uses its own renderer
    const { openForwardsManager } = await import('./forwards.js');
    openForwardsManager();
    return;
  }
  renderResources();
}
export function setRtab() { for (const t of ['networks', 'storage', 'profiles', 'forwards']) $(`#rtab-${t}`)?.classList.toggle('active', appState.rtab === t); }

export function typeForTab(t) { return t === 'storage' ? 'storage-pools' : t; }
const TYPE_LABEL = { profiles: 'profile', networks: 'network', 'storage-pools': 'pool' };
const RESOURCE_TEMPLATES = {
  profiles: { name: '', description: '', config: {}, devices: {} },
  networks: { name: '', type: 'bridge', description: '', config: { 'ipv4.address': 'auto', 'ipv4.nat': 'true' } },
  'storage-pools': { name: '', driver: 'dir', description: '', config: {} },
};

async function ensurePoolSchemas() {
  if (!appState.poolSchemas) appState.poolSchemas = await api('GET', '/api/storage-pool-schemas');
  return appState.poolSchemas;
}

export async function openPoolEditor(mode, name = null) {
  await ensurePoolSchemas();
  appState.poolClusterMembers = [];
  try { const cl = await api('GET', `/api/servers/${appState.currentServer}/cluster`); if (cl.enabled) appState.poolClusterMembers = (cl.members || []).map((m) => m.name); } catch { /* standalone */ }
  let existing = null; let driver = appState.poolSchemas.drivers[0];
  let perMemberExisting = {};
  if (mode === 'edit') {
    existing = await api('GET', `/api/servers/${appState.currentServer}/storage-pools/${encodeURIComponent(name)}`);
    driver = existing.driver || driver;
    const schema = appState.poolSchemas.schemas[driver];
    // Only fetched when there's actually a resizable per-member field to show — the
    // cluster-wide GET above has no `size`/`source` in its merged view (those can differ
    // per member), so editing size on a clustered pool needs each member's OWN config.
    if (appState.poolClusterMembers.length && schema && schema.perMember.includes('size')) {
      const entries = await Promise.all(appState.poolClusterMembers.map(async (m) => {
        try { return [m, await api('GET', `/api/servers/${appState.currentServer}/storage-pools/${encodeURIComponent(name)}?target=${encodeURIComponent(m)}`)]; }
        catch { return [m, null]; }
      }));
      perMemberExisting = Object.fromEntries(entries);
    }
  }
  appState.poolEditState = { mode, name, driver, existing, perMemberExisting };
  $('#pool-ed-title').textContent = mode === 'edit' ? `Edit pool ${name}` : 'New storage pool';
  const sel = $('#pool-ed-driver');
  sel.innerHTML = appState.poolSchemas.drivers.map((d) => `<option value="${d}">${d}</option>`).join('');
  sel.value = driver; sel.disabled = mode === 'edit';           // driver immutable on edit
  $('#pool-ed-name').value = mode === 'edit' ? name : '';
  $('#pool-ed-name').disabled = mode === 'edit';                // name immutable
  $('#pool-ed-desc').value = existing ? (existing.description || '') : '';
  $('#pool-ed-raw').value = '';
  $('#pool-ed-error').textContent = '';
  renderPoolFields();
  $('#pool-editor-dialog').showModal();
}

export function renderPoolFields() {
  const { mode, existing } = appState.poolEditState;
  const driver = $('#pool-ed-driver').value;
  appState.poolEditState.driver = driver;
  const schema = appState.poolSchemas.schemas[driver];
  const cfg = (existing && existing.config) || {};
  const clustered = appState.poolClusterMembers.length > 0 && schema.perMember.length > 0;
  const shared = schema.fields.filter((f) => !(clustered && f.perMember));
  $('#pool-ed-fields').innerHTML = shared.map((f) => {
    const val = cfg[f.key] ?? (f.default ?? '');
    const locked = mode === 'edit' && f.immutable ? 'disabled' : '';
    if (f.type === 'bool') return `<label class="pool-f"><input type="checkbox" data-pk="${f.key}" ${String(val) === 'true' ? 'checked' : ''} ${locked}/> ${escapeHtml(f.label)}</label>`;
    return `<label class="pool-f"><span>${escapeHtml(f.label)}${f.required ? ' *' : ''}</span><input data-pk="${f.key}" type="${f.type === 'number' ? 'number' : 'text'}" value="${String(val).replace(/"/g, '&quot;')}" placeholder="${(f.help || '').replace(/"/g, '&quot;')}" ${locked}/></label>`;
  }).join('');
  const pm = $('#pool-ed-permember');
  if (clustered && mode !== 'edit') {
    pm.innerHTML = `<h4>Per-member (${schema.perMember.join(', ')})</h4>` + appState.poolClusterMembers.map((m) => `<div class="snap-row pm-row" data-member="${escapeHtml(m)}"><strong>${escapeHtml(m)}</strong>` + schema.perMember.map((k) => `<label>${k} <input data-pm="${k}" /></label>`).join('') + `</div>`).join('');
  } else if (clustered && mode === 'edit' && schema.perMember.includes('size')) {
    // Source is intentionally NOT editable here (stays immutable everywhere) — this
    // block exists purely to grow each member's size, one member at a time, since a
    // pool's size (like source) can differ per member and Incus can only grow it, never
    // shrink it.
    const existingByMember = appState.poolEditState.perMemberExisting || {};
    pm.innerHTML = `<h4>Per-member size</h4><p class="muted pm-size-note">Incus can only grow a loop-backed pool's size, never shrink it. A member with no size reported has a real device/dataset with no Incus-managed size to grow.</p>` + appState.poolClusterMembers.map((m) => {
      const mCfg = (existingByMember[m] && existingByMember[m].config) || {};
      // `source` is populated by Incus for EVERY pool, loop-file or real device — it's
      // literally the loop file's own path (e.g. /var/lib/incus/disks/default.img) when
      // the pool IS loop-backed, so its presence can't be used to tell the two apart.
      // `size` is the real signal: Incus only reports/accepts it for loop-backed pools.
      const curSize = mCfg.size || '';
      const resizable = !!curSize;
      const disabled = resizable ? '' : 'disabled';
      const help = resizable ? `current: ${escapeHtml(curSize)}` : `${mCfg.source ? `source: ${escapeHtml(mCfg.source)} — ` : ''}no Incus-managed size to grow`;
      return `<div class="snap-row pm-row" data-member="${escapeHtml(m)}" data-current-size="${escapeHtml(curSize)}"><strong>${escapeHtml(m)}</strong><label>Size <input data-pm-size value="${escapeHtml(curSize)}" placeholder="e.g. 50GiB" ${disabled}/></label><span class="muted pm-size-help">${help}</span></div>`;
    }).join('');
  } else { pm.innerHTML = ''; }
}

export async function savePool() {
  const { mode, name } = appState.poolEditState;
  const driver = $('#pool-ed-driver').value;
  const values = {};
  document.querySelectorAll('#pool-ed-fields [data-pk]').forEach((el) => { values[el.dataset.pk] = el.type === 'checkbox' ? el.checked : el.value; });
  const description = $('#pool-ed-desc').value;
  // Destructive-device guard: a source under /dev/ makes Incus ERASE and reformat that
  // device. Only relevant on create (source is immutable/locked on edit).
  if (mode !== 'edit') {
    const devs = [];
    if (typeof values.source === 'string' && values.source.trim().startsWith('/dev/')) devs.push(`shared: ${values.source.trim()}`);
    document.querySelectorAll('#pool-ed-permember .pm-row').forEach((row) => {
      const el = row.querySelector('[data-pm="source"]');
      const v = el && el.value.trim();
      if (v && v.startsWith('/dev/')) devs.push(`${row.dataset.member}: ${v}`);
    });
    if (devs.length && !(await confirmDialog(`This will ERASE and reformat these block devices — all data on them will be lost:\n\n${devs.join('\n')}\n\nContinue?`))) return;
  }
  try {
    if (mode === 'edit') {
      // Only send the members whose size input actually changed from what was loaded —
      // an unchanged input is a no-op the server would accept anyway, but there's no
      // reason to issue an extra Incus call for it.
      const perMemberSize = {};
      document.querySelectorAll('#pool-ed-permember .pm-row').forEach((row) => {
        const input = row.querySelector('[data-pm-size]');
        if (!input || input.disabled) return;
        const newSize = input.value.trim();
        if (newSize && newSize !== (row.dataset.currentSize || '')) perMemberSize[row.dataset.member] = newSize;
      });
      await api('PUT', `/api/servers/${appState.currentServer}/storage-pools/${encodeURIComponent(name)}`, { driver, description, values, perMemberSize });
    } else {
      // In a cluster, EVERY driver needs the per-member "pending" step first — even ceph,
      // which has no per-member fields. So when clustered, send one perMember entry per
      // member (carrying any per-member row values; empty for ceph). Non-cluster → [].
      const rows = {};
      document.querySelectorAll('#pool-ed-permember .pm-row').forEach((row) => {
        const mv = {}; row.querySelectorAll('[data-pm]').forEach((el) => { mv[el.dataset.pm] = el.value; });
        rows[row.dataset.member] = mv;
      });
      const perMember = appState.poolClusterMembers.map((m) => ({ target: m, values: rows[m] || {} }));
      await api('POST', `/api/servers/${appState.currentServer}/storage-pools`, { driver, name: $('#pool-ed-name').value, description, values, perMember });
    }
    $('#pool-editor-dialog').close();
    await reloadResources();
  } catch (e) { $('#pool-ed-error').textContent = e.message; }
}

export function exportPoolToYaml() {
  const { mode, name } = appState.poolEditState;
  const driver = $('#pool-ed-driver').value;
  const values = {};
  document.querySelectorAll('#pool-ed-fields [data-pk]').forEach((el) => { values[el.dataset.pk] = el.type === 'checkbox' ? el.checked : el.value; });
  const description = $('#pool-ed-desc').value;
  const perMember = [];
  document.querySelectorAll('#pool-ed-permember .pm-row').forEach((row) => {
    const mv = {}; row.querySelectorAll('[data-pm]').forEach((el) => { mv[el.dataset.pm] = el.value; });
    if (Object.keys(mv).length) perMember.push({ target: row.dataset.member, values: mv });
  });
  const yaml = buildGitopsYaml('storage-pool', name || $('#pool-ed-name').value, { driver, description, ...values, perMember });
  copyToClipboard(yaml);
  toast('Storage pool YAML copied to clipboard — paste into your GitOps repo.', 'success');
}

async function ensureNetSchemas() { if (!appState.netSchemas) appState.netSchemas = await api('GET', '/api/network-schemas'); return appState.netSchemas; }

export async function openNetworkEditor(mode, name = null) {
  await ensureNetSchemas();
  appState.netClusterMembers = [];
  try { const cl = await api('GET', `/api/servers/${appState.currentServer}/cluster`); if (cl.enabled) appState.netClusterMembers = (cl.members || []).map((m) => m.name); } catch { /* standalone */ }
  let existing = null; let type = appState.netSchemas.types[0];
  if (mode === 'edit') { existing = await api('GET', `/api/servers/${appState.currentServer}/networks/${encodeURIComponent(name)}`); type = existing.type || type; }
  appState.netEditState = { mode, name, type, existing };
  $('#net-ed-title').textContent = mode === 'edit' ? `Edit network ${name}` : 'New network';
  const sel = $('#net-ed-type');
  sel.innerHTML = appState.netSchemas.types.map((t) => `<option value="${t}">${t}</option>`).join('');
  sel.value = type; sel.disabled = mode === 'edit';
  $('#net-ed-name').value = mode === 'edit' ? name : ''; $('#net-ed-name').disabled = mode === 'edit';
  $('#net-ed-desc').value = existing ? (existing.description || '') : '';
  $('#net-ed-error').textContent = '';
  renderNetworkFields();
  $('#network-editor-dialog').showModal();
}

export function renderNetworkFields() {
  const { mode, existing } = appState.netEditState;
  const type = $('#net-ed-type').value; appState.netEditState.type = type;
  const schema = appState.netSchemas.schemas[type];
  const cfg = (existing && existing.config) || {};
  const clustered = appState.netClusterMembers.length > 0 && schema.perMember.length > 0;
  const shared = schema.fields.filter((f) => !(clustered && f.perMember));
  $('#net-ed-fields').innerHTML = shared.map((f) => {
    const val = cfg[f.key] ?? (f.default ?? '');
    const locked = mode === 'edit' && f.immutable ? 'disabled' : '';
    if (f.type === 'bool') return `<label class="pool-f"><input type="checkbox" data-nk="${f.key}" ${String(val) === 'true' ? 'checked' : ''} ${locked}/> ${escapeHtml(f.label)}</label>`;
    return `<label class="pool-f"><span>${escapeHtml(f.label)}${f.required ? ' *' : ''}</span><input data-nk="${f.key}" type="${f.type === 'number' ? 'number' : 'text'}" value="${String(val).replace(/"/g, '&quot;')}" placeholder="${(f.help || '').replace(/"/g, '&quot;')}" ${locked}/></label>`;
  }).join('');
  const pm = $('#net-ed-permember');
  if (clustered && mode !== 'edit') {
    pm.innerHTML = `<h4>Per-member (${schema.perMember.join(', ')})</h4>` + appState.netClusterMembers.map((m) => `<div class="snap-row pm-row" data-member="${escapeHtml(m)}"><strong>${escapeHtml(m)}</strong>` + schema.perMember.map((k) => `<label>${k} <input data-pm="${k}" /></label>`).join('') + `</div>`).join('');
  } else { pm.innerHTML = ''; }
}

export async function saveNetwork() {
  const { mode, name } = appState.netEditState;
  const type = $('#net-ed-type').value;
  const values = {};
  document.querySelectorAll('#net-ed-fields [data-nk]').forEach((el) => { values[el.dataset.nk] = el.type === 'checkbox' ? el.checked : el.value; });
  const description = $('#net-ed-desc').value;
  try {
    if (mode === 'edit') {
      await api('PUT', `/api/servers/${appState.currentServer}/networks/${encodeURIComponent(name)}`, { type, description, values });
    } else {
      const rows = {};
      document.querySelectorAll('#net-ed-permember .pm-row').forEach((row) => { const mv = {}; row.querySelectorAll('[data-pm]').forEach((el) => { mv[el.dataset.pm] = el.value; }); rows[row.dataset.member] = mv; });
      const perMember = appState.netClusterMembers.map((m) => ({ target: m, values: rows[m] || {} }));
      await api('POST', `/api/servers/${appState.currentServer}/networks`, { type, name: $('#net-ed-name').value, description, values, perMember });
    }
    $('#network-editor-dialog').close();
    await reloadResources();
  } catch (e) { $('#net-ed-error').textContent = e.message; }
}

export function exportNetworkToYaml() {
  const { mode, name, existing } = appState.netEditState;
  const type = $('#net-ed-type').value;
  const values = {};
  document.querySelectorAll('#net-ed-fields [data-nk]').forEach((el) => { values[el.dataset.nk] = el.type === 'checkbox' ? el.checked : el.value; });
  const description = $('#net-ed-desc').value;
  const perMember = [];
  document.querySelectorAll('#net-ed-permember .pm-row').forEach((row) => {
    const mv = {}; row.querySelectorAll('[data-pm]').forEach((el) => { mv[el.dataset.pm] = el.value; });
    if (Object.keys(mv).length) perMember.push({ target: row.dataset.member, values: mv });
  });
  const yaml = buildGitopsYaml('network', name || $('#net-ed-name').value, { type, description, ...values, perMember });
  copyToClipboard(yaml);
  toast('Network YAML copied to clipboard — paste into your GitOps repo.', 'success');
}

async function ensureProfileSchema() { if (!appState.profileSchema) appState.profileSchema = await api('GET', '/api/profile-schema'); return appState.profileSchema; }
function profDeviceTypeKnown(t) { return appState.profileSchema.deviceTypes.includes(t); }

export function kvRow(k = '', v = '') {
  return `<div class="snap-row kv-row"><input class="kv-k" placeholder="key" value="${String(k).replace(/"/g, '&quot;')}"/><input class="kv-v" placeholder="value" value="${String(v).replace(/"/g, '&quot;')}"/><button type="button" class="ghost compact kv-del">✕</button></div>`;
}

export function renderDeviceCard(name = '', type = 'nic', values = {}) {
  const schema = appState.profileSchema.deviceSchemas[type];
  const typeOpts = [...appState.profileSchema.deviceTypes, 'raw'].map((t) => `<option value="${t}" ${t === type ? 'selected' : ''}>${t}</option>`).join('');
  let fieldsHtml;
  if (schema) {
    fieldsHtml = schema.fields.map((f) => {
      const val = values[f.key] ?? '';
      if (f.optionsFrom) {
        // dropdown of installed resources (pools/networks); keep the current value even if it's gone
        const names = appState.profResourceOptions[f.optionsFrom] || [];
        const all = [...new Set(['', ...names, ...(val ? [String(val)] : [])])];
        return `<label>${escapeHtml(f.label)}${f.required ? ' *' : ''}<select data-dk="${f.key}">${all.map((o) => `<option value="${escapeHtml(o)}" ${String(val) === o ? 'selected' : ''}>${escapeHtml(o) || '—'}</option>`).join('')}</select></label>`;
      }
      if (f.type === 'select') return `<label>${escapeHtml(f.label)}<select data-dk="${f.key}">${(f.options || []).map((o) => `<option value="${o}" ${String(val) === o ? 'selected' : ''}>${o || '—'}</option>`).join('')}</select></label>`;
      return `<label>${escapeHtml(f.label)}${f.required ? ' *' : ''}<input data-dk="${f.key}" value="${String(val).replace(/"/g, '&quot;')}" placeholder="${(f.help || '').replace(/"/g, '&quot;')}"/></label>`;
    }).join('');
  } else {
    const raw = Object.entries(values).filter(([k]) => k !== 'type');
    fieldsHtml = `<label>Device type <input data-draw-type value="${escapeHtml(type === 'raw' ? '' : type)}" placeholder="e.g. unix-char"/></label><div class="draw-kv">${(raw.length ? raw.map(([k, v]) => kvRow(k, v)) : [kvRow()]).join('')}</div><button type="button" class="ghost compact draw-add">+ key</button>`;
  }
  return `<div class="device-card" data-dtype="${type}"><div class="snap-row"><label>Name <input class="dev-name" value="${String(name).replace(/"/g, '&quot;')}" placeholder="e.g. eth0, root"/></label><label>Type <select class="dev-type">${typeOpts}</select></label><button type="button" class="ghost compact danger dev-del">Remove</button></div><div class="dev-fields">${fieldsHtml}</div></div>`;
}

export async function openProfileEditor(mode, name = null) {
  await ensureProfileSchema();
  try {
    const r = await api('GET', `/api/servers/${appState.currentServer}/resources`);
    appState.profResourceOptions = { pools: (r.pools || []).map((p) => p.name), networks: (r.networks || []).map((n) => n.name) };
  } catch { appState.profResourceOptions = { pools: [], networks: [] }; }
  let existing = null;
  if (mode === 'edit') existing = await api('GET', `/api/servers/${appState.currentServer}/profiles/${encodeURIComponent(name)}`);
  appState.profEditState = { mode, name };
  $('#prof-ed-title').textContent = mode === 'edit' ? `Edit profile ${name}` : 'New profile';
  $('#prof-ed-name').value = mode === 'edit' ? name : ''; $('#prof-ed-name').disabled = mode === 'edit';
  $('#prof-ed-desc').value = existing?.description || '';
  const cfg = existing?.config || {};
  $('#prof-ed-cpu').value = cfg['limits.cpu'] || '';
  $('#prof-ed-mem').value = cfg['limits.memory'] || '';
  $('#prof-ed-ci-userdata').value = cfg['cloud-init.user-data'] || '';
  $('#prof-ed-ci-vendordata').value = cfg['cloud-init.vendor-data'] || '';
  $('#prof-ed-ci-networkconfig').value = cfg['cloud-init.network-config'] || '';
  const curated = appState.profileSchema.config.curated; const prot = appState.profileSchema.config.protectedPrefixes;
  const adv = Object.entries(cfg).filter(([k]) => !curated.includes(k) && !prot.some((p) => k.startsWith(p)));
  $('#prof-ed-config').innerHTML = adv.map(([k, v]) => kvRow(k, v)).join('');
  $('#prof-ed-devices').innerHTML = Object.entries(existing?.devices || {}).map(([dn, d]) => renderDeviceCard(dn, profDeviceTypeKnown(d.type) ? d.type : 'raw', d)).join('');
  $('#prof-ed-error').textContent = '';
  $('#profile-editor-dialog').showModal();
}

function collectDevices() {
  const list = [];
  document.querySelectorAll('#prof-ed-devices .device-card').forEach((card) => {
    const dname = card.querySelector('.dev-name').value.trim();
    let type = card.querySelector('.dev-type').value;
    const values = {};
    card.querySelectorAll('[data-dk]').forEach((el) => { if (el.value !== '') values[el.dataset.dk] = el.value; });
    const rawType = card.querySelector('[data-draw-type]');
    if (rawType) { type = rawType.value.trim() || 'none'; card.querySelectorAll('.draw-kv .kv-row').forEach((r) => { const k = r.querySelector('.kv-k').value.trim(); const v = r.querySelector('.kv-v').value; if (k) values[k] = v; }); }
    list.push({ name: dname, type, values });
  });
  return list;
}

export async function saveProfile() {
  const { mode, name } = appState.profEditState;
  const config = {};
  document.querySelectorAll('#prof-ed-config .kv-row').forEach((r) => { const k = r.querySelector('.kv-k').value.trim(); const v = r.querySelector('.kv-v').value; if (k) config[k] = v; });
  const body = {
    description: $('#prof-ed-desc').value, cpu: $('#prof-ed-cpu').value, memory: $('#prof-ed-mem').value,
    cloudInitUserData: $('#prof-ed-ci-userdata').value, cloudInitVendorData: $('#prof-ed-ci-vendordata').value, cloudInitNetworkConfig: $('#prof-ed-ci-networkconfig').value,
    config, devices: collectDevices(),
  };
  try {
    if (mode === 'edit') await api('PUT', `/api/servers/${appState.currentServer}/profiles/${encodeURIComponent(name)}`, body);
    else await api('POST', `/api/servers/${appState.currentServer}/profiles`, { name: $('#prof-ed-name').value, ...body });
    $('#profile-editor-dialog').close();
    await reloadResources();
  } catch (e) { $('#prof-ed-error').textContent = e.message; }
}

export function exportProfileToYaml() {
  const { mode, name } = appState.profEditState;
  const config = {};
  document.querySelectorAll('#prof-ed-config .kv-row').forEach((r) => { const k = r.querySelector('.kv-k').value.trim(); const v = r.querySelector('.kv-v').value; if (k) config[k] = v; });
  const body = {
    description: $('#prof-ed-desc').value, cpu: $('#prof-ed-cpu').value, memory: $('#prof-ed-mem').value,
    cloudInitUserData: $('#prof-ed-ci-userdata').value, cloudInitVendorData: $('#prof-ed-ci-vendordata').value, cloudInitNetworkConfig: $('#prof-ed-ci-networkconfig').value,
    config, devices: collectDevices(),
  };
  const yaml = buildGitopsYaml('profile', name || $('#prof-ed-name').value, body);
  copyToClipboard(yaml);
  toast('Profile YAML copied to clipboard — paste into your GitOps repo.', 'success');
}

function openResourceEditor(type, mode, name, obj) {
  appState.editorState = { type, mode, name };
  $('#reditor-title').textContent = `${mode === 'new' ? 'New' : 'Edit'} ${TYPE_LABEL[type]}`;
  $('#reditor-json').value = JSON.stringify(obj, null, 2);
  $('#reditor-error').textContent = '';
  $('#resource-editor-dialog').showModal();
}
export async function newResource() {
  if (appState.rtab === 'storage') return openPoolEditor('new');
  if (appState.rtab === 'networks') return openNetworkEditor('new');
  if (appState.rtab === 'profiles') return openProfileEditor('new');
  if (appState.rtab === 'forwards') { const { openForwardEditor } = await import('./forwards.js'); return openForwardEditor('new', appState.resourcesData.networks[0]?.name); }
  const type = typeForTab(appState.rtab); openResourceEditor(type, 'new', null, RESOURCE_TEMPLATES[type]);
}
export async function editResource(type, name) {
  if (type === 'storage-pools') return openPoolEditor('edit', name);
  if (type === 'networks') return openNetworkEditor('edit', name);
  if (type === 'profiles') return openProfileEditor('edit', name);
  let obj;
  try { obj = await api('GET', `/api/servers/${appState.currentServer}/${type}/${encodeURIComponent(name)}`); }
  catch (e) { await alertDialog(e.message); return; }
  const edit = { description: obj.description || '', config: obj.config || {} };
  if (type === 'profiles') edit.devices = obj.devices || {};
  openResourceEditor(type, 'edit', name, edit);
}
export async function saveResource() {
  let body;
  try { body = JSON.parse($('#reditor-json').value); }
  catch (e) { $('#reditor-error').textContent = `Invalid JSON: ${e.message}`; return; }
  const { type, mode, name } = appState.editorState;
  try {
    if (mode === 'new') await api('POST', `/api/servers/${appState.currentServer}/${type}`, body);
    else await api('PUT', `/api/servers/${appState.currentServer}/${type}/${encodeURIComponent(name)}`, body);
    $('#resource-editor-dialog').close();
    await reloadResources();
  } catch (e) { $('#reditor-error').textContent = e.message; }
}
export async function deleteResource(type, name) {
  if (!(await confirmDialog(`Delete ${TYPE_LABEL[type]} "${name}"? This cannot be undone.`))) return;
  try { await api('DELETE', `/api/servers/${appState.currentServer}/${type}/${encodeURIComponent(name)}`); await reloadResources(); }
  catch (e) { await alertDialog(e.message); }
}
async function reloadResources() {
  try { appState.resourcesData = await api('GET', `/api/servers/${appState.currentServer}/resources`); }
  catch (e) { $('#resources-status').textContent = e.message; }
  renderResources();
  if (['networks', 'storage', 'profiles'].includes(appState.activeCenter)) await loadResourceCenter(appState.activeCenter);
}

export function renderResources() {
  const type = typeForTab(appState.rtab);
  $('#resources-new').textContent = `New ${TYPE_LABEL[type]}`;
  const thead = $('#resources-table thead'), tbody = $('#resources-table tbody');
  tbody.innerHTML = '';
  const actionCell = (canEdit, name) => {
    const td = document.createElement('td'); td.className = 'admin-only';
    if (canEdit) { td.append(useBtn('Edit', () => editResource(type, name))); td.append(useBtn('Delete', () => deleteResource(type, name))); }
    return td;
  };
  if (appState.rtab === 'networks') {
    thead.innerHTML = '<tr><th>Name</th><th>Type</th><th>Managed</th><th class="admin-only"></th></tr>';
    for (const n of appState.resourcesData.networks) { const tr = document.createElement('tr'); tr.append(cell(n.name), cell(n.type), cell(n.managed ? 'yes' : '')); tr.append(actionCell(n.managed, n.name)); tbody.append(tr); }
  } else if (appState.rtab === 'storage') {
    thead.innerHTML = '<tr><th>Name</th><th>Driver</th><th>Usage</th><th class="admin-only"></th></tr>';
    for (const p of appState.resourcesData.pools) { const tr = document.createElement('tr'); const u = document.createElement('td'); u.append(barEl('', p.used, p.total)); tr.append(cell(p.name), cell(p.driver)); tr.append(u); tr.append(actionCell(true, p.name)); tbody.append(tr); }
  } else {
    thead.innerHTML = '<tr><th>Name</th><th>Description</th><th>Used by</th><th class="admin-only"></th></tr>';
    for (const p of appState.resourcesData.profiles) { const tr = document.createElement('tr'); tr.append(cell(p.name), cell(p.description), cell(String(p.usedBy))); tr.append(actionCell(true, p.name)); tbody.append(tr); }
  }
}

function buildGitopsYaml(kind, name, body) {
  const lines = [`apiVersion: incus.io/v1`, `kind: ${capitalize(kind)}`, `metadata:`, `  name: ${name}`, `spec:`];
  for (const [key, value] of Object.entries(body)) {
    if (value === '' || value === null || value === undefined) continue;
    if (Array.isArray(value)) {
      if (value.length === 0) continue;
      lines.push(`  ${key}:`);
      for (const item of value) {
        if (typeof item === 'object') {
          lines.push(`    -`);
          for (const [k, v] of Object.entries(item)) {
            lines.push(`      ${k}: ${yamlValue(v)}`);
          }
        } else {
          lines.push(`    - ${yamlValue(item)}`);
        }
      }
    } else if (typeof value === 'object') {
      lines.push(`  ${key}:`);
      for (const [k, v] of Object.entries(value)) {
        lines.push(`    ${k}: ${yamlValue(v)}`);
      }
    } else {
      lines.push(`  ${key}: ${yamlValue(value)}`);
    }
  }
  return lines.join('\n');
}

function capitalize(s) {
  return s.charAt(0).toUpperCase() + s.slice(1).replace('-', ' ');
}

function yamlValue(v) {
  if (typeof v === 'boolean') return v ? 'true' : 'false';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') {
    if (/^[0-9]+$/.test(v) || v === 'true' || v === 'false') return `"${v}"`;
    if (v.includes(':') || v.includes('#') || v.includes('"') || v.includes("'")) return `"${v.replace(/"/g, '\\"')}"`;
    return v;
  }
  return String(v);
}

async function copyToClipboard(text) {
  try { await navigator.clipboard.writeText(text); }
  catch { prompt('Copy to clipboard:', text); }
}
