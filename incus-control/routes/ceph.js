import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';

// Normalizes the three raw Ceph restful-module responses into one shape.
// Best-effort field mapping — see lib/cephClient.js's header comment for
// why, and correct here (not the client) if Ceph's actual field names differ.
function normalizeCephHealth(health, osds, pools) {
  const checksObj = (health && health.checks) || {};
  const checks = Object.entries(checksObj).map(([code, c]) => ({
    code,
    severity: (c && c.severity) || '',
    message: (c && c.summary && c.summary.message) || '',
  }));
  const osdList = Array.isArray(osds) ? osds : [];
  const up = osdList.filter((o) => o.up).length;
  const inCount = osdList.filter((o) => o.in).length;
  const poolList = Array.isArray(pools) ? pools : [];
  const normalizedPools = poolList.map((p) => ({
    name: p.pool_name || p.name || '',
    pgNum: Number(p.pg_num) || 0,
    usedBytes: Number(p.stats && p.stats.bytes_used) || 0,
    totalBytes: Number(p.stats && p.stats.max_avail) || 0,
  }));
  // No dedicated PG-stats endpoint is called (see Global Constraints) — total PG
  // count is derived from summed pool pg_num; active+clean is approximated as
  // "all of them" when overall health is OK, else left at 0 (unknown) rather
  // than guessing a number that could be wrong.
  const pgTotal = normalizedPools.reduce((a, p) => a + p.pgNum, 0);
  return {
    configured: true,
    reachable: true,
    overallStatus: (health && health.status) || 'HEALTH_ERR',
    checks,
    osds: { up, in: inCount, total: osdList.length },
    pgs: { total: pgTotal, activeClean: (health && health.status) === 'HEALTH_OK' ? pgTotal : 0 },
    pools: normalizedPools,
  };
}

export function cephRoutes({ getServerStore, cephClientFactory }) {
  const router = Router();

  router.get('/api/servers/:serverId/ceph/health', asyncHandler(async (req, res) => {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) return res.status(404).json({ error: 'unknown server' });
    if (!server.cephApiKey) return res.json({ configured: false });
    try {
      const client = cephClientFactory(server);
      const [health, osds, pools] = await Promise.all([client.getHealth(), client.getOsdStatus(), client.getPools()]);
      res.json(normalizeCephHealth(health, osds, pools));
    } catch (e) {
      res.json({ configured: true, reachable: false, error: e.message || 'Ceph endpoint unreachable' });
    }
  }));

  return router;
}
