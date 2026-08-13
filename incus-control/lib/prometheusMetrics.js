// Pure Prometheus text-exposition formatter (no I/O). Deliberately built only from data the
// app already computes on its normal 60s alert-evaluation cycle and its server registry —
// scraping this endpoint never triggers a live call to any registered Incus server, so a
// tight Prometheus scrape interval can't add load to the fleet it's monitoring.
const HELP = {
  up: '# HELP incus_control_up Whether the incus-control process is running (always 1 if this endpoint responded).\n# TYPE incus_control_up gauge',
  servers: '# HELP incus_control_servers_total Number of Incus servers registered in this instance.\n# TYPE incus_control_servers_total gauge',
  reachable: '# HELP incus_control_server_reachable Whether the last alert-evaluation cycle could reach this server (1) or not (0).\n# TYPE incus_control_server_reachable gauge',
  alerts: '# HELP incus_control_alerts_active Number of currently active (unresolved) alerts, by severity.\n# TYPE incus_control_alerts_active gauge',
};

function escapeLabelValue(v) {
  return String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');
}

export function formatPrometheusMetrics({ servers = [], activeAlerts = [] } = {}) {
  const unreachableServerIds = new Set(activeAlerts.filter((a) => a.rule === 'server-unreachable').map((a) => a.serverId));
  const severities = ['critical', 'warning'];
  const alertCounts = Object.fromEntries(severities.map((s) => [s, 0]));
  for (const a of activeAlerts) { if (a.severity in alertCounts) alertCounts[a.severity] += 1; }

  const lines = [
    HELP.up,
    'incus_control_up 1',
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
  ];
  return lines.join('\n');
}
