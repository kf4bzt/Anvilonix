// Pure Prometheus text-exposition formatter (no I/O). Deliberately built only from data the
// app already computes on its normal 60s alert-evaluation cycle and its server registry —
// scraping this endpoint never triggers a live call to any registered Incus server, so a
// tight Prometheus scrape interval can't add load to the fleet it's monitoring.
const HELP = {
  up: '# HELP incus_control_up Whether the incus-control process is running (always 1 if this endpoint responded).\n# TYPE incus_control_up gauge',
  buildInfo: '# HELP incus_control_build_info Build/runtime info for the running process; value is always 1, the version and node_version are in the labels.\n# TYPE incus_control_build_info gauge',
  servers: '# HELP incus_control_servers_total Number of Incus servers registered in this instance.\n# TYPE incus_control_servers_total gauge',
  reachable: '# HELP incus_control_server_reachable Whether the last alert-evaluation cycle could reach this server (1) or not (0).\n# TYPE incus_control_server_reachable gauge',
  alerts: '# HELP incus_control_alerts_active Number of currently active (unresolved) alerts, by severity.\n# TYPE incus_control_alerts_active gauge',
  alertsByRule: '# HELP incus_control_alerts_active_by_rule Number of currently active (unresolved) alerts, by server and rule.\n# TYPE incus_control_alerts_active_by_rule gauge',
  // gauge, not counter: this reflects the last recorded runs currently retained (the store
  // caps history, see lib/backupStore.js), a bounded snapshot, not a monotonically
  // increasing total since process start — a Prometheus counter/rate() would misread it.
  backupRunsRecorded: '# HELP incus_control_backup_runs_recorded Backup runs currently retained in history, by outcome (bounded window, not a lifetime total).\n# TYPE incus_control_backup_runs_recorded gauge',
  backupLastRunSuccess: '# HELP incus_control_backup_last_run_success Whether the most recent recorded backup run for this server/instance succeeded (1) or failed (0).\n# TYPE incus_control_backup_last_run_success gauge',
  backupLastRunTimestamp: '# HELP incus_control_backup_last_run_timestamp_seconds Unix timestamp of the most recent recorded backup run for this server/instance.\n# TYPE incus_control_backup_last_run_timestamp_seconds gauge',
  // Opportunistic cache, not a periodic evaluation: only present for a server once the app
  // has computed its confidence score for some other reason (viewing the dashboard, Fleet
  // Overview, or a Jarvis get_confidence read) since this process started. Use the
  // accompanying timestamp gauge to detect a stale or entirely absent score.
  confidenceScore: '# HELP incus_control_confidence_score Last computed infrastructure confidence score (0-100) for this server. Absent until the app has evaluated it at least once since startup.\n# TYPE incus_control_confidence_score gauge',
  confidenceLastEvaluatedTimestamp: '# HELP incus_control_confidence_last_evaluated_timestamp_seconds Unix timestamp the confidence score above was last computed.\n# TYPE incus_control_confidence_last_evaluated_timestamp_seconds gauge',
  // gauge, not counter: same reasoning as backupRunsRecorded above — this reflects the
  // usage store's currently-retained cumulative totals (reset via the admin "Reset usage"
  // action), not a true monotonic-since-process-start counter.
  jarvisTokens: '# HELP incus_control_jarvis_tokens_total Jarvis token usage by provider and direction (retained cumulative total; resettable by an admin, not a lifetime counter).\n# TYPE incus_control_jarvis_tokens_total gauge',
};

function escapeLabelValue(v) {
  return String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

function unixSeconds(iso) {
  const ms = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(ms) ? Math.round(ms / 1000) : null;
}

export function formatPrometheusMetrics({ servers = [], activeAlerts = [], backupRuns = [], confidenceByServerId = {}, buildInfo = {}, jarvisUsageByProvider = {} } = {}) {
  const { version = 'unknown', nodeVersion = 'unknown' } = buildInfo;
  const unreachableServerIds = new Set(activeAlerts.filter((a) => a.rule === 'server-unreachable').map((a) => a.serverId));
  const severities = ['critical', 'warning'];
  const alertCounts = Object.fromEntries(severities.map((s) => [s, 0]));
  for (const a of activeAlerts) { if (a.severity in alertCounts) alertCounts[a.severity] += 1; }

  const serverNameById = new Map(servers.map((s) => [s.id, s.name]));

  // Per server/rule/severity breakdown — lets Prometheus alert on which server/rule is
  // firing rather than just a global severity total. Only known, registered servers are
  // labeled by name; an alert for a since-removed server falls back to its id.
  const byRuleCounts = new Map();
  for (const a of activeAlerts) {
    const k = `${a.serverId} ${a.rule} ${a.severity}`;
    byRuleCounts.set(k, (byRuleCounts.get(k) || 0) + 1);
  }
  const byRuleEntries = [...byRuleCounts.entries()].map(([k, count]) => {
    const [serverId, rule, severity] = k.split(' ');
    return { serverId, rule, severity, count };
  });

  const backupOutcomes = ['success', 'failed'];
  const backupCounts = Object.fromEntries(backupOutcomes.map((o) => [o, 0]));
  // backupRuns is newest-first (see backupStore.recordRun's unshift), so the first entry
  // seen for a given server/instance pair is its most recent run.
  const lastRunByKey = new Map();
  for (const r of backupRuns) {
    if (r.status in backupCounts) backupCounts[r.status] += 1;
    const k = `${r.serverId} ${r.instance}`;
    if (!lastRunByKey.has(k)) lastRunByKey.set(k, r);
  }
  const lastRuns = [...lastRunByKey.values()];

  // Only emit for a serverId that's both cached AND still a registered server — an entry
  // left over from a since-deleted server would otherwise leak into the output forever
  // (the cache is never explicitly cleared on server removal).
  const confidenceEntries = Object.entries(confidenceByServerId).filter(([serverId]) => serverNameById.has(serverId));

  const lines = [
    HELP.up,
    'incus_control_up 1',
    '',
    HELP.buildInfo,
    `incus_control_build_info{version="${escapeLabelValue(version)}",node_version="${escapeLabelValue(nodeVersion)}"} 1`,
    '',
    HELP.servers,
    `incus_control_servers_total ${servers.length}`,
    '',
    HELP.reachable,
    ...servers.map((s) => `incus_control_server_reachable{server="${escapeLabelValue(s.name)}",server_id="${escapeLabelValue(s.id)}"} ${unreachableServerIds.has(s.id) ? 0 : 1}`),
    '',
    HELP.alerts,
    ...severities.map((sev) => `incus_control_alerts_active{severity="${sev}"} ${alertCounts[sev]}`),
    '',
    HELP.alertsByRule,
    ...byRuleEntries.map(({ serverId, rule, severity, count }) => `incus_control_alerts_active_by_rule{server="${escapeLabelValue(serverNameById.get(serverId) || serverId)}",server_id="${escapeLabelValue(serverId)}",rule="${escapeLabelValue(rule)}",severity="${escapeLabelValue(severity)}"} ${count}`),
    '',
    HELP.backupRunsRecorded,
    ...backupOutcomes.map((o) => `incus_control_backup_runs_recorded{status="${o}"} ${backupCounts[o]}`),
    '',
    HELP.backupLastRunSuccess,
    ...lastRuns.map((r) => `incus_control_backup_last_run_success{server="${escapeLabelValue(serverNameById.get(r.serverId) || '')}",server_id="${escapeLabelValue(r.serverId)}",instance="${escapeLabelValue(r.instance)}"} ${r.status === 'success' ? 1 : 0}`),
    '',
    HELP.backupLastRunTimestamp,
    ...lastRuns
      .map((r) => ({ r, ts: unixSeconds(r.finishedAt || r.startedAt || r.timestamp) }))
      .filter(({ ts }) => ts != null)
      .map(({ r, ts }) => `incus_control_backup_last_run_timestamp_seconds{server="${escapeLabelValue(serverNameById.get(r.serverId) || '')}",server_id="${escapeLabelValue(r.serverId)}",instance="${escapeLabelValue(r.instance)}"} ${ts}`),
    '',
    HELP.confidenceScore,
    ...confidenceEntries.map(([serverId, c]) => `incus_control_confidence_score{server="${escapeLabelValue(serverNameById.get(serverId))}",server_id="${escapeLabelValue(serverId)}"} ${c.score}`),
    '',
    HELP.confidenceLastEvaluatedTimestamp,
    ...confidenceEntries
      .map(([serverId, c]) => ({ serverId, ts: unixSeconds(c.evaluatedAt) }))
      .filter(({ ts }) => ts != null)
      .map(({ serverId, ts }) => `incus_control_confidence_last_evaluated_timestamp_seconds{server="${escapeLabelValue(serverNameById.get(serverId))}",server_id="${escapeLabelValue(serverId)}"} ${ts}`),
    '',
    HELP.jarvisTokens,
    ...Object.entries(jarvisUsageByProvider).flatMap(([provider, t]) => [
      `incus_control_jarvis_tokens_total{provider="${escapeLabelValue(provider)}",direction="input"} ${t.inputTokens}`,
      `incus_control_jarvis_tokens_total{provider="${escapeLabelValue(provider)}",direction="output"} ${t.outputTokens}`,
    ]),
    '',
  ];
  return lines.join('\n');
}
