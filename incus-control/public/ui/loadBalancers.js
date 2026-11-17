import { appState } from './state.js';
import { $, alertDialog, api, confirmDialog, escapeHtml } from './core.js';
import { openCenter } from './fleet.js';

// Load balancers are HAProxy containers whose configuration Control renders. Creating and
// editing them happens in the Anvilonix Dashboard; this screen lists and deletes them.
const MOVED = 'Load balancers are created and edited in the Anvilonix Dashboard: Infrastructure → Resources → Load balancers.';

export function wireLoadBalancers() {
  document.querySelectorAll('[data-gateway-tab="loadbalancers"]').forEach(btn => {
    btn.addEventListener('click', () => { appState.activeCenter = 'loadbalancers'; openCenter('loadbalancers'); });
  });
  document.addEventListener('click', (e) => { if (e.target.id === 'center-create-lb') openLBEditor('new'); });
  document.addEventListener('click', (e) => { if (e.target.id === 'center-refresh-lbs') openCenter('loadbalancers'); });
  $('#lb-manager-create')?.addEventListener('click', () => openLBEditor('new'));
  $('#lb-manager-close')?.addEventListener('click', () => $('#lb-manager-dialog').close());
  $('#lb-editor-close')?.addEventListener('click', () => $('#lb-editor-dialog').close());
  $('#lb-editor-cancel')?.addEventListener('click', () => $('#lb-editor-dialog').close());
  $('#lb-backends-close')?.addEventListener('click', () => $('#lb-backends-dialog').close());
}

export async function openLoadBalancerManager() {
  if (!appState.currentServer) { alertDialog('Select a server first.'); return; }
  appState.activeCenter = 'loadbalancers';
  openCenter('loadbalancers');
}

export async function openLBEditor() { alertDialog(MOVED); }
export async function openLBBackends() { alertDialog(MOVED); }

// Deletion is bound to the instance UUID from the latest list.
export async function deleteLoadBalancer(name, expectedUuid) {
  if (!(await confirmDialog(`Delete load balancer "${escapeHtml(name)}" and its container?`))) return;
  try {
    await api('DELETE', `/api/servers/${appState.currentServer}/loadbalancers/${encodeURIComponent(name)}`, { expectedUuid });
    openCenter('loadbalancers');
  } catch (e) { alertDialog(e.message); }
}
