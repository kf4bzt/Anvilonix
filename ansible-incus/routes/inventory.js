import { Router } from 'express';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname } from 'node:path';
import { asyncHandler } from '../lib/asyncHandler.js';
import { parseInventory, serializeInventory } from '../lib/inventory.js';
import { requireRole } from '../auth/auth.js';

export function inventoryRoutes({ getConfig }) {
  const router = Router();

  router.get('/api/inventory', asyncHandler(async (_req, res) => {
    const cfg = await getConfig();
    try {
      const text = await readFile(cfg.inventoryPath, 'utf8');
      res.json(parseInventory(text));
    } catch (err) {
      if (err.code === 'ENOENT') return res.json({ sections: [] });
      throw err;
    }
  }));

  router.put('/api/inventory', requireRole('operator'), asyncHandler(async (req, res) => {
    const cfg = await getConfig();
    const model = req.body && Array.isArray(req.body.sections) ? req.body : { sections: [] };
    const text = serializeInventory(model);
    await mkdir(dirname(cfg.inventoryPath), { recursive: true });
    await writeFile(cfg.inventoryPath, text, 'utf8');
    res.json({ ok: true });
  }));

  return router;
}
