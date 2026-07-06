import { Router } from 'express';
import { saveConfig } from '../lib/config.js';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';

const WRITABLE = ['controllerIp', 'notify', 'vaultPasswordFile', 'inventoryPath'];

function safe(cfg) {
  const { passwordHash, sessionSecret, ...rest } = cfg;
  return rest;
}

export function configRoutes(getConfig, configPath) {
  const router = Router();

  router.get('/api/config', asyncHandler(async (_req, res) => {
    res.json(safe(await getConfig()));
  }));

  router.put('/api/config', requireRole('admin'), asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    for (const key of WRITABLE) {
      if (key in (req.body || {})) cfg[key] = req.body[key];
    }
    await saveConfig(configPath, cfg);
    res.json(safe(cfg));
  }));

  return router;
}
