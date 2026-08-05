// Assembles a compact, LLM-ready plain-text summary of current fleet state
// for the chat assistant's system prompt. Reuses summarizeServer — the same
// per-server confidence/health computation GET /api/overview already uses —
// and copies its per-server try/catch isolation exactly (one unreachable
// server never breaks the rest of the snapshot).
import { summarizeServer } from './overview.js';

export async function buildSnapshot({ getServerStore, clientFactory, getAlertStore, getUpdatesStore }) {
  const servers = await getServerStore().list();
  const updatesSnap = await getUpdatesStore().snapshot();
  const serverLines = await Promise.all(servers.map(async (s) => {
    try {
      const client = await clientFactory(s);
      const guestUpdatesByInstance = (updatesSnap.guestUpdates || {})[s.id] || {};
      const summary = await summarizeServer(client, s.name, guestUpdatesByInstance);
      const pool = summary.worstPoolPct == null ? 'n/a' : `${summary.worstPoolPct}%`;
      return `- "${s.name}": reachable, ${summary.instances.running}/${summary.instances.total} instances running, confidence ${summary.confidence.score}% (${summary.confidence.label}), worst storage pool ${pool}`;
    } catch {
      return `- "${s.name}": unreachable`;
    }
  }));

  const { active } = await getAlertStore().snapshot();
  const alertLines = active.length
    ? active.map((a) => `- [${a.severity || 'warning'}] ${a.title || a.key}`).join('\n')
    : 'No active alerts.';

  return [
    `Fleet snapshot (${servers.length} server${servers.length === 1 ? '' : 's'}):`,
    serverLines.join('\n') || '(no servers registered)',
    '',
    `Active alerts (${active.length}):`,
    alertLines,
  ].join('\n');
}
