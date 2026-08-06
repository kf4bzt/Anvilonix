// Pure — no DOM dependency, so it's unit-testable in Node directly
// (test/cephMigrationBlock.test.js), despite living alongside the
// DOM-heavy public/app.js that consumes it.
//
// True OSD "flapping" (repeatedly going up/down) can't be detected from a
// single point-in-time health snapshot — "any OSD currently down/not-in"
// is used as the practical proxy instead.
export function cephMigrationBlock(health) {
  if (!health) {
    return { blocked: true, reason: "Couldn't verify Ceph health — migration is disabled until it can be checked." };
  }
  if (!health.configured) {
    return { blocked: false, reason: '' };
  }
  if (!health.reachable) {
    return { blocked: true, reason: `Ceph endpoint is unreachable (${health.error || 'unknown error'}) — migration is disabled until cluster health can be verified.` };
  }
  if (health.overallStatus !== 'HEALTH_OK') {
    return { blocked: true, reason: `Ceph reports ${health.overallStatus} — migration is disabled until the cluster is healthy.` };
  }
  if (health.osds.up < health.osds.total || health.osds.in < health.osds.total) {
    return { blocked: true, reason: `${health.osds.total - health.osds.up} of ${health.osds.total} Ceph OSDs are down — migration is disabled until all OSDs are up.` };
  }
  return { blocked: false, reason: '' };
}
