// Assembles a compact, LLM-ready plain-text summary of current fleet state
// for the chat assistant's system prompt. The per-server summary itself
// (confidence/health, same computation GET /api/overview uses) comes from
// snapshotCache rather than a live client call — a chat turn that doesn't
// touch fleet state doesn't need to re-hit every Incus server on every
// message, and this reuses the exact cache/coalescing/invalidation the
// dashboard already relies on (see server.js's assistantFleetCache). Keeps
// the per-server try/catch isolation the old direct-call version had: one
// unreachable server never breaks the rest of the snapshot.
export async function buildSnapshot({ getServerStore, getSnapshotCache, getAlertStore }) {
  const servers = await getServerStore().list();
  const snapshotCache = getSnapshotCache();
  const serverLines = await Promise.all(servers.map(async (s) => {
    try {
      const { value: summary } = await snapshotCache.get(s.id);
      const pool = summary.worstPoolPct == null ? 'n/a' : `${summary.worstPoolPct}%`;
      const members = summary.cluster?.enabled && Array.isArray(summary.cluster.memberNames) && summary.cluster.memberNames.length
        ? ` Cluster nodes: ${summary.cluster.memberNames.map((name) => `"${name}"`).join(', ')} (members of this one server, not separate servers).`
        : '';
      return `- "${s.name}": reachable, ${summary.instances.running}/${summary.instances.total} instances running, confidence ${summary.confidence.score}% (${summary.confidence.label}), worst storage pool ${pool}.${members}`;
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
