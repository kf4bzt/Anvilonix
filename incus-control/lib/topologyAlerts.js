const text = (value, max = 1000) => typeof value === 'string' ? value.slice(0, max) : '';
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;

// This is a projection of the existing alert evaluator, not a new probe or
// notification system. No webhook configuration, tokens or backup errors pass.
export async function collectTopologyAlerts(store, serverId, { timeoutMs = 5000 } = {}) {
  let timer;
  try {
    const raw = await Promise.race([store.topologySnapshot(serverId), new Promise((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), timeoutMs);
    })]);
    if (!Array.isArray(raw?.active)) throw new Error('invalid alert snapshot');
    let skipped = 0;
    const items = raw.active.flatMap(row => {
      if (row?.serverId !== serverId) return [];
      if (row.state !== 'active' || typeof row.key !== 'string' || typeof row.rule !== 'string' || typeof row.subject !== 'string' || row.key.length > 600 || row.rule.length > 100 || row.subject.length > 300 || !['critical','warning','info'].includes(row.severity)) { skipped++; return []; }
      return [{ key: text(row.key, 600), rule: text(row.rule, 100), subject: text(row.subject, 300), severity: row.severity,
        title: text(row.title, 300), message: text(row.message), firstSeen: timestamp(row.firstSeen), lastSeen: timestamp(row.lastSeen) }];
    });
    return { schemaVersion: 1, status: skipped ? 'partial' : 'available', readAt: new Date().toISOString(),
      evaluatedAt: timestamp(raw.evaluation?.startedAt), completedAt: timestamp(raw.evaluation?.completedAt), items,
      message: skipped ? 'Some stored alert records were invalid and were excluded. Alert coverage is incomplete.' : '' };
  } catch { return { schemaVersion: 1, status: 'unavailable', readAt: new Date().toISOString(), evaluatedAt: null, completedAt: null, items: [], message: 'Alert context could not be loaded. No conclusion about resource health can be drawn.' }; }
  finally { clearTimeout(timer); }
}
