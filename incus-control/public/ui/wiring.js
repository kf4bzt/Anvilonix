import { requestJarvisAccountSetup } from '../jarvisAccountSetup.js';
import { appState } from './state.js';
import { $, alertDialog, api } from './core.js';
import { renderEvents, toast } from './feedback.js';
import { applyTheme, boot } from './dashboard.js';
import { openAlertConfig, saveAlertConfig, sendDigestNow, testAlertWebhook } from './alerts.js';
import { closeRecommendationReview, recommendationTarget } from './instances.js';
import { closeInstanceDrawer, createDrawerSnapshot, downloadDrawerLogs, loadDrawerLogs, loadDrawerSnapshots, renderDrawerLogText, restoreDrawerSnapshot, saveDrawerSnapshotSchedule, setDrawerTab, toggleDrawerLogFollow, updateRecoveryNamePreview, withSelectedInstance } from './drawer.js';
import { act, openConsole, openProtectedAction, runProtectedAction } from './actions.js';
import { dashboardPoller } from './widgets.js';
import { addPort } from './workloadPorts.js';
import { openLogs } from './logs.js';
import { openConfig } from './instanceConfig.js';
import { saveAsTemplate } from './create.js';
import { jarvisMessages, renderJarvisMessages, sendJarvisMessage } from './jarvis.js';



export function wireWiring() {
  $('#jarvis-form')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#jarvis-input');
    const text = input.value.trim();
    if (!text) return;
    input.value = '';
    await sendJarvisMessage(text);
  });
  $('#jarvis-messages')?.addEventListener('click', async (e) => {
    const retryText = e.target?.dataset?.jarvisRetry;
    if (retryText) { sendJarvisMessage(retryText); return; }
    const explainId = e.target?.dataset?.actionExplain;
    if (explainId) {
      const proposal = jarvisMessages.find(message => message.pendingAction?.id === explainId)?.pendingAction;
      if (proposal) await sendJarvisMessage(`Explain this proposed action, its risks, and rollback without executing it or creating another proposal.\n${JSON.stringify({ description: proposal.description, rollback: proposal.rollback })}`);
      return;
    }
    const approveId = e.target?.dataset?.actionApprove;
    const rejectId = e.target?.dataset?.actionReject;
    const id = approveId || rejectId;
    if (!id) return;
    const msg = jarvisMessages.find((m) => m.pendingAction && m.pendingAction.id === id);
    if (!msg || msg.pendingAction.busy) return;
    msg.pendingAction.busy = true;
    try {
      if (approveId) {
        let approvalBody;
        if (msg.pendingAction.accountSetup) {
          const account = await requestJarvisAccountSetup({ recreate: msg.pendingAction.recreate === true });
          if (account === null) return;
          if (account.family) approvalBody = { accountSetup: account };
        }
        if (msg.pendingAction.recreate) approvalBody = { ...approvalBody, confirmRecreate: true };
        const actionResult = await api('POST', `/api/assistant/actions/${id}/approve`, approvalBody);
        msg.pendingAction.resolved = 'approved';
        // Sent as role:'user' so it actually reaches the model on the next turn (role:'system'
        // is stripped server-side) — without this, the model's context never learns the action
        // executed, and a later "what's it set to now?" gets answered from its stale prior read
        // instead of a fresh one. displayRole keeps it looking like a system notice, not a fake
        // human message, in the transcript.
        jarvisMessages.push({ role: 'user', displayRole: 'system', content: actionResult.status === 'running' ? `[Action approved] Backup run ${actionResult.runId} started. Completion is not yet confirmed. Use get_backups to check its status.` : `[Action approved] "${msg.pendingAction.description}" was approved and has now been executed.` });
      } else {
        await api('POST', `/api/assistant/actions/${id}/reject`);
        msg.pendingAction.resolved = 'rejected';
        jarvisMessages.push({ role: 'user', displayRole: 'system', content: `[Action rejected] "${msg.pendingAction.description}" was rejected and was NOT executed.` });
      }
    } catch (err) {
      // Same reasoning as the approved/rejected messages above: without this, a ticket that
      // expired (5-minute TTL) or failed to resolve for some other reason leaves the model's
      // context saying nothing either way, so a later "did that go through?" gets answered
      // from the original proposal text as if it were still pending or had succeeded.
      if (err.proposalRetained) { toast(err.message, 'error'); return; }
      const expired = /expired|already resolved/i.test(err.message);
      msg.pendingAction.resolved = expired ? 'expired' : `error:${err.message}`;
      const verb = approveId ? 'approved' : 'rejected';
      const content = err.actionPartial
        ? `[Action incomplete] ${err.message}`
        : expired
        ? `[Action expired] "${msg.pendingAction.description}" could not be ${verb} — it expired or was already resolved before a human acted on it. It was NOT executed. Propose it again if it's still needed.`
        : `[Action failed] "${msg.pendingAction.description}" could not be ${verb}: ${err.message}. It was NOT executed.`;
      jarvisMessages.push({ role: 'user', displayRole: 'system', content });
    } finally { msg.pendingAction.busy = false; }
    renderJarvisMessages();
  });
  $('#alerts-close')?.addEventListener('click', () => $('#alerts-dialog').close());
  $('#alerts-config-open')?.addEventListener('click', openAlertConfig);
  $('#ac-close')?.addEventListener('click', () => $('#alert-config-dialog').close());
  $('#ac-save')?.addEventListener('click', saveAlertConfig);
  $('#ac-test')?.addEventListener('click', testAlertWebhook);
  $('#ac-digest-send-now')?.addEventListener('click', sendDigestNow);
  $('#ports-close').addEventListener('click', () => $('#ports-dialog').close());
  $('#ports-add').addEventListener('submit', addPort);
  renderEvents();

  // Instance details drawer controls
  document.querySelectorAll('[data-drawer-tab]').forEach((button) => button.addEventListener('click', () => setDrawerTab(button.dataset.drawerTab)));
  $('#drawer-recommendation-primary')?.addEventListener('click', () => { if (appState.activeRecommendation) setDrawerTab(recommendationTarget(appState.activeRecommendation).tab); });
  $('#drawer-recommendation-resolve')?.addEventListener('click', () => closeRecommendationReview('resolved'));
  $('#drawer-recommendation-dismiss')?.addEventListener('click', () => closeRecommendationReview('dismissed'));

  $('#drawer-log-search')?.addEventListener('input', renderDrawerLogText);
  $('#drawer-log-refresh')?.addEventListener('click', () => loadDrawerLogs({ append: (appState.drawerLogActiveSource || 'console') === 'console' }));
  $('#drawer-log-follow')?.addEventListener('click', toggleDrawerLogFollow);
  $('#drawer-log-download')?.addEventListener('click', downloadDrawerLogs);

  $('#drawer-copy-ip')?.addEventListener('click', async () => {
    if (!appState.selectedInstance?.ipv4) return toast('This instance does not have an IP address yet.', 'info');
    try { await navigator.clipboard.writeText(appState.selectedInstance.ipv4); toast('IP address copied to the clipboard.', 'success', 'Copied'); }
    catch { toast('Your browser blocked clipboard access.', 'error'); }
  });
  $('#drawer-close')?.addEventListener('click', closeInstanceDrawer);
  $('#instance-drawer-backdrop')?.addEventListener('click', closeInstanceDrawer);
  $('#drawer-primary-action')?.addEventListener('click', () => withSelectedInstance(async (inst) => {
    const action = inst.status === 'Running' ? 'stop' : 'start';
    closeInstanceDrawer();
    if (action === 'stop') openProtectedAction(inst.name, 'stop'); else await act(inst.name, action);
  }));
  $('#drawer-console')?.addEventListener('click', () => withSelectedInstance((inst) => openConsole(inst.name)));
  $('#drawer-restart')?.addEventListener('click', () => withSelectedInstance((inst) => { closeInstanceDrawer(); openProtectedAction(inst.name, 'restart'); }));
  $('#drawer-save-template')?.addEventListener('click', async () => {
    if (!appState.selectedInstance || !appState.currentServer) return;
    try {
      const spec = await api('GET', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(appState.selectedInstance.name)}/template-spec`);
      await saveAsTemplate(spec);
    } catch (e) { toast(e.message, 'error'); }
  });
  $('#drawer-snapshots')?.addEventListener('click', () => setDrawerTab('snapshots'));
  $('#drawer-snapshot-refresh')?.addEventListener('click', () => loadDrawerSnapshots({ force: true }));
  $('#drawer-snapshot-create')?.addEventListener('submit', createDrawerSnapshot);
  $('#drawer-snapshot-schedule')?.addEventListener('submit', saveDrawerSnapshotSchedule);
  $('#drawer-logs')?.addEventListener('click', () => withSelectedInstance((inst) => openLogs(inst)));
  $('#drawer-config')?.addEventListener('click', () => withSelectedInstance((inst) => openConfig(inst.name)));
  $('#drawer-check-updates')?.addEventListener('click', () => withSelectedInstance(async (inst) => {
    const btn = $('#drawer-check-updates'); const msg = $('#drawer-check-updates-msg');
    if (msg) msg.textContent = '';
    btn.disabled = true;
    try {
      await api('POST', `/api/servers/${appState.currentServer}/instances/${encodeURIComponent(inst.name)}/check-updates`);
      await dashboardPoller.poke({ force: true });
      toast('Guest package updates checked.', 'success');
    } catch (e) {
      if (msg) msg.textContent = e.message; else await alertDialog(e.message);
    } finally {
      btn.disabled = false;
    }
  }));
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#instance-drawer')?.classList.contains('open')) closeInstanceDrawer(); });

  $('#drawer-recovery-purpose')?.addEventListener('change', updateRecoveryNamePreview);
  $('#drawer-snapshot-name')?.addEventListener('input', updateRecoveryNamePreview);
  $('#drawer-recovery-milestone')?.addEventListener('change', updateRecoveryNamePreview);
  $('#recovery-restore-confirm')?.addEventListener('click', () => appState.pendingRestoreSnapshot && restoreDrawerSnapshot(appState.pendingRestoreSnapshot.name));
  $('#protected-action-confirm')?.addEventListener('click', () => runProtectedAction(true));
  $('#protected-action-anyway')?.addEventListener('click', () => runProtectedAction(false));

  boot();

  $('#theme-toggle')?.addEventListener('click', () => applyTheme(document.body.dataset.theme === 'neon' ? 'standard' : 'neon'));
}
