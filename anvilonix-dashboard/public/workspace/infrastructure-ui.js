const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const bytes = value => Number.isFinite(value) ? `${(value / 1024**3).toFixed(1)} GiB` : 'Not reported';
const table = (headers, rows) => rows.length ? `<div class="table-wrap"><table><thead><tr>${headers.map(h => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(row => `<tr>${row.map(c => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '<p class="muted">No resources reported.</p>';
const inspect = (kind, name) => `<button class="text-link" data-resource-kind="${esc(kind)}" data-resource-name="${esc(name)}">${esc(name)} →</button>`;
const inventoryGroup = (id, title, subtitle, count, content, expanded) => `<details class="instance-action-group resource-inventory-group" data-resource-group="${id}" ${expanded.includes(id) ? 'open' : ''}><summary><span class="action-group-copy"><strong>${esc(title)} · ${esc(count)}</strong><small>${esc(subtitle)}</small></span></summary><div class="action-group-content">${content}</div></details>`;
export function renderInfrastructureInventory(data, expanded = ['networks']) {
  const available = data.resourcesStatus === 'connected';
  const unavailable = '<div class="callout">Resource inventory unavailable. This does not mean the server has no resources.</div>';
  const group = (id, title, subtitle, rows, content) => inventoryGroup(id, title, subtitle, available ? rows.length : 'Unavailable', available ? content : unavailable, expanded);
  return `<p class="muted">Checked ${esc(new Date(data.checkedAt).toLocaleString())}. Expand a section to inspect its resources.</p>` +
    group('networks', 'Networks', 'Managed networks and external host interfaces', data.networks,
      table(['NAME', 'TYPE', 'MANAGEMENT'], data.networks.map(n => [inspect('networks', n.name), esc(n.type || 'Not reported'), n.managed === true ? 'Incus managed' : n.managed === false ? 'External / host' : 'Not reported']))) +
    group('pools', 'Storage pools', 'Drivers, state and reported capacity', data.pools,
      `<p class="muted">Capacity is reported by the connected endpoint. Shared pools and member-local pools can overlap; these figures are not summed.</p>${table(['NAME', 'DRIVER', 'STATE', 'USED / CAPACITY'], data.pools.map(p => [inspect('storage-pools', p.name), esc(p.driver), esc(p.status), `${bytes(p.used)} / ${bytes(p.total)}`]))}`) +
    group('profiles', 'Profiles', 'Shared settings, devices and references', data.profiles,
      table(['NAME', 'DESCRIPTION', 'REFERENCES'], data.profiles.map(p => [inspect('profiles', p.name), esc(p.description || '—'), esc(p.usedByCount ?? 'Not reported')]))) +
    inventoryGroup('members', 'Cluster members', 'Node state, roles, resources and Incus versions', data.clusterStatus !== 'connected' ? 'Unavailable' : !data.clusterEnabled ? 'Standalone' : data.members.length,
      data.clusterStatus !== 'connected' ? '<div class="callout">Cluster membership unavailable.</div>' : !data.clusterEnabled ? '<p class="muted">Clustering is disabled or was not reported by Control.</p>' : table(['MEMBER', 'STATE', 'ROLES', 'CPU / MEMORY', 'VERSION'], data.members.map(m => [esc(m.name), esc(m.status || 'Unknown'), esc(m.roles.join(', ') || '—'), `${esc(m.cpuThreads ?? 'Not reported')} threads / ${bytes(m.memoryTotal)}`, esc(m.incusVersion || 'Not reported')])), expanded);
}
export function renderResourceDetail(kind, data) {
  const facts = Object.entries({Name:data.name, Description:data.description || '—', Type:data.type || data.driver || kind, State:data.status || 'Not reported', References:data.usedByCount ?? 'Not reported'});
  return `<dl class="fact-list">${facts.map(([k,v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}</dl><h3>Selected settings</h3>${table(['SETTING', 'VALUE'], Object.entries(data.config).map(([k,v]) => [esc(k), esc(v)]))}${kind === 'profiles' ? `<h3>Profile devices</h3>${table(['DEVICE', 'TYPE', 'NETWORK / POOL', 'SIZE'], (data.devices || []).map(d => [esc(d.name), esc(d.type || 'Not reported'), esc(d.network || d.pool || '—'), esc(d.size || '—')]))}` : ''}<p class="muted">Only selected settings are shown. Credentials, cloud-init, host paths and arbitrary configuration are excluded. References can include resources outside the current instance list.</p><button class="secondary" data-resource-back>← Resource inventory</button>`;
}
