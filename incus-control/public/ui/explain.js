import { appState } from './state.js';
import { $, api } from './core.js';
import { openAlerts } from './alerts.js';
import { closeConsole } from './actions.js';
import { kvRow, newResource, renderDeviceCard, renderNetworkFields, renderPoolFields, renderResources, saveNetwork, savePool, saveProfile, saveResource, setRtab, exportNetworkToYaml, exportPoolToYaml, exportProfileToYaml } from './resources.js';
import { createUser, openUsers, openPorts } from './workloadPorts.js';
import { loadLogs, stopFollow, toggleFollow } from './logs.js';
import { addConfigRow, addNic, saveConfig, saveProfiles } from './instanceConfig.js';
import { openCenter } from './fleet.js';
import { saveGitopsFile } from './updatesGitops.js';

async function explainRequest(text, kind) {
  try {
    const { explanation, truncated } = await api('POST', '/api/assistant/explain', { text, kind });
    return truncated
      ? `Note: only the most recent portion of this content was sent for explanation, since it exceeded the size limit.\n\n${explanation}`
      : explanation;
  } catch (e) { return `Unable to generate an explanation: ${e.message}`; }
}

export async function openExplainDialog(text, kind, contextLabel) {
  $('#explain-title').textContent = contextLabel ? `Explain — ${contextLabel}` : 'Explain';
  $('#explain-body').textContent = 'Generating explanation…';
  $('#explain-dialog').showModal();
  $('#explain-body').textContent = await explainRequest(text, kind);
}

const jarvisPanelHomeParent = document.getElementById('jarvis-panel')?.parentElement || null;
const jarvisPanelHomeNext = document.getElementById('jarvis-panel')?.nextElementSibling || null;
export function restoreJarvisPanel() {
  const panel = $('#jarvis-panel');
  if (!panel || !panel.classList.contains('embedded')) return;
  panel.classList.remove('embedded');
  if (jarvisPanelHomeParent) {
    if (jarvisPanelHomeNext && jarvisPanelHomeNext.parentElement === jarvisPanelHomeParent) {
      jarvisPanelHomeParent.insertBefore(panel, jarvisPanelHomeNext);
    } else {
      jarvisPanelHomeParent.appendChild(panel);
    }
  }
  $('#jarvis-launcher')?.classList.toggle('hidden', !appState.assistantEnabled);
}

export function wireExplain() {
  $('#browse-images').addEventListener('click', () => openCenter('images'));

  $('#console-close').addEventListener('click', () => $('#console-dialog').close());
  $('#console-dialog').addEventListener('close', closeConsole); // covers Close button + Escape key
  $('#logs-close').addEventListener('click', () => $('#logs-dialog').close());
  $('#logs-refresh').addEventListener('click', loadLogs);
  $('#logs-follow-btn').addEventListener('click', toggleFollow);
  $('#logs-dialog').addEventListener('close', stopFollow); // Close button + Escape tear down the socket
  $('#explain-close')?.addEventListener('click', () => $('#explain-dialog').close());

  $('#logs-explain')?.addEventListener('click', async () => {
    const text = $('#logs-content').textContent;
    const panel = $('#logs-explanation'); const body = $('#logs-explanation-body');
    panel.classList.remove('hidden');
    body.textContent = 'Generating explanation…';
    body.textContent = await explainRequest(text, 'log');
  });

  $('#config-close').addEventListener('click', () => $('#config-dialog').close());
  $('#cfg-save-profiles').addEventListener('click', saveProfiles);
  $('#cfg-save-config').addEventListener('click', saveConfig);
  $('#cfg-config-add').addEventListener('submit', (e) => {
    e.preventDefault();
    addConfigRow($('#cfg-config-key').value.trim(), $('#cfg-config-value').value);
    $('#cfg-config-key').value = ''; $('#cfg-config-value').value = '';
  });
  $('#cfg-nic-add').addEventListener('submit', addNic);
  $('#cfg-open-ports')?.addEventListener('click', () => {
    if (!appState.configInstance) return;
    openPorts(appState.configInstance);
  });

  $('#health-btn').addEventListener('click', () => openCenter('health'));
  $('#resources-close').addEventListener('click', () => $('#resources-dialog').close());
  $('#rtab-networks').addEventListener('click', () => { appState.rtab = 'networks'; setRtab(); renderResources(); });
  $('#rtab-storage').addEventListener('click', () => { appState.rtab = 'storage'; setRtab(); renderResources(); });
  $('#rtab-profiles').addEventListener('click', () => { appState.rtab = 'profiles'; setRtab(); renderResources(); });
  $('#resources-new').addEventListener('click', newResource);
  $('#reditor-cancel').addEventListener('click', () => $('#resource-editor-dialog').close());
  $('#reditor-save').addEventListener('click', saveResource);
  $('#gitops-ed-cancel')?.addEventListener('click', () => $('#gitops-file-editor-dialog').close());
  $('#gitops-ed-save')?.addEventListener('click', saveGitopsFile);
  $('#pool-ed-driver')?.addEventListener('change', renderPoolFields);
  $('#pool-ed-cancel')?.addEventListener('click', () => $('#pool-editor-dialog').close());
  $('#pool-ed-export')?.addEventListener('click', exportPoolToYaml);
  $('#pool-ed-save')?.addEventListener('click', savePool);
  $('#net-ed-type')?.addEventListener('change', renderNetworkFields);
  $('#net-ed-cancel')?.addEventListener('click', () => $('#network-editor-dialog').close());
  $('#net-ed-export')?.addEventListener('click', exportNetworkToYaml);
  $('#net-ed-save')?.addEventListener('click', saveNetwork);
  $('#prof-ed-cancel')?.addEventListener('click', () => $('#profile-editor-dialog').close());
  $('#prof-ed-export')?.addEventListener('click', exportProfileToYaml);
  $('#prof-ed-save')?.addEventListener('click', saveProfile);
  $('#prof-ed-add-cfg')?.addEventListener('click', () => { $('#prof-ed-config').insertAdjacentHTML('beforeend', kvRow()); });
  $('#prof-ed-add-device')?.addEventListener('click', () => { $('#prof-ed-devices').insertAdjacentHTML('beforeend', renderDeviceCard('', 'nic', {})); });
  $('#profile-editor-dialog')?.addEventListener('click', (e) => {
    if (e.target.classList.contains('kv-del') || e.target.classList.contains('dev-del')) e.target.closest('.kv-row, .device-card').remove();
    if (e.target.classList.contains('draw-add')) e.target.previousElementSibling.insertAdjacentHTML('beforeend', kvRow());
  });
  $('#prof-ed-devices')?.addEventListener('change', (e) => {
    if (!e.target.classList.contains('dev-type')) return;
    const card = e.target.closest('.device-card');
    card.outerHTML = renderDeviceCard(card.querySelector('.dev-name').value, e.target.value, {});
  });


  $('#users-btn').addEventListener('click', openUsers);
  $('#users-close').addEventListener('click', () => $('#users-dialog').close());
  $('#new-user-form').addEventListener('submit', createUser);

  $('#alerts-bell')?.addEventListener('click', openAlerts);
}
