import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';

export function monitoringRoutes({ getServerStore, clientFactory }) {
  const router = Router();

  async function clientFor(req, res) {
    const server = await getServerStore().get(req.params.serverId);
    if (!server) { 
      res.status(404).json({ error: 'unknown server' }); 
      return null; 
    }
    return clientFactory(server);
  }

  // Get overall cluster monitoring data
  router.get('/api/servers/:serverId/monitoring', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); 
    if (!c) return;

    try {
      // Get instance data
      const instances = await c.listInstances();
      
      // Get server resources
      const resources = await c.getResources();
      
      // Get storage pools
      const pools = await c.listStoragePools();
      
      // Get networks
      const networks = await c.listNetworks();
      
      // Get server info
      const serverInfo = await c.serverInfo();
      
      // Process instance data for monitoring
      const processedInstances = (instances || []).map(instance => ({
        name: instance.name,
        status: instance.status,
        cpu: instance.cpu?.used || 0,
        memory: instance.memory?.used || 0,
        disk: instance.disk?.used || 0,
        type: instance.type,
        architecture: instance.architecture,
        ipv4: instance.ipv4 || [],
        created: instance.created_at,
        updated: instance.updated_at
      }));

      // Calculate overall stats
      const stats = {
        totalInstances: processedInstances.length,
        runningInstances: processedInstances.filter(i => i.status === 'Running').length,
        stoppedInstances: processedInstances.filter(i => i.status === 'Stopped').length,
        virtualMachines: processedInstances.filter(i => i.type === 'virtual-machine').length,
        containers: processedInstances.filter(i => i.type === 'container').length,
        totalMemory: resources.memory?.total || 0,
        usedMemory: resources.memory?.used || 0,
        totalDisk: resources.disk?.total || 0,
        usedDisk: resources.disk?.used || 0,
        totalCpu: resources.cpu?.total || 0,
        usedCpu: resources.cpu?.used || 0,
        totalStorage: pools.reduce((sum, pool) => sum + (pool.driver === 'dir' ? pool.space.total : pool.space.used), 0),
        usedStorage: pools.reduce((sum, pool) => sum + (pool.driver === 'dir' ? pool.space.used : 0), 0),
        totalNetworks: networks.length,
        serverVersion: serverInfo.environment?.server_version || ''
      };

      res.json({
        stats,
        instances: processedInstances,
        pools: pools.map(p => ({ name: p.name, driver: p.driver, space: p.space })),
        networks: networks.map(n => ({ name: n.name, type: n.type, managed: n.managed })),
        timestamp: Date.now()
      });
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch monitoring data', details: error.message });
    }
  }));

  // Get specific instance monitoring data
  router.get('/api/servers/:serverId/monitoring/instance/:instanceName', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); 
    if (!c) return;

    try {
      const instance = await c.getInstance(req.params.instanceName);
      
      if (!instance) {
        return res.status(404).json({ error: 'Instance not found' });
      }

      const instanceData = {
        name: instance.name,
        status: instance.status,
        cpu: instance.cpu?.used || 0,
        memory: instance.memory?.used || 0,
        disk: instance.disk?.used || 0,
        type: instance.type,
        architecture: instance.architecture,
        ipv4: instance.ipv4 || [],
        created: instance.created_at,
        updated: instance.updated_at,
        config: instance.config,
        devices: instance.devices
      };

      res.json(instanceData);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch instance monitoring data', details: error.message });
    }
  }));

  // Get instance logs
  router.get('/api/servers/:serverId/monitoring/instance/:instanceName/logs', asyncHandler(async (req, res) => {
    const c = await clientFor(req, res); 
    if (!c) return;

    try {
      const logs = await c.getInstanceLogs(req.params.instanceName);
      res.json({ logs });
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch instance logs', details: error.message });
    }
  }));

  return router;
}