// Shared by the direct UI's health/resources routes and Jarvis's
// list_storage_pools read tool. Extracted verbatim from what was previously
// a local closure (assemblePools) inside routes/health.js.
import { normalizePool } from './health.js';

export async function assembleStoragePools(client) {
  const list = await client.listStoragePools();
  const out = [];
  for (const p of (Array.isArray(list) ? list : [])) {
    let space = {};
    try { const r = await client.storagePoolResources(p.name); space = (r && r.space) || {}; } catch { space = {}; }
    out.push(normalizePool(p, space));
  }
  return out;
}
