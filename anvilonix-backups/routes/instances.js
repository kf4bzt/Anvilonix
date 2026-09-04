import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { decryptSecret } from '../lib/secretBox.js';
import { normalizeIncusInstance, normalizeDockerContainer } from '../lib/instanceList.js';

// Live, read-only inventory across every registered source — the point is
// removing the need to already know an instance's name before you can back
// it up. One aggregated fetch, not one per source (mirrors incus-control's
// /api/overview): a single unreachable source must never drop the rest of
// the list, so each source's entry carries its own reachable/error.
export function instanceRoutes({ getSourceStore, incusClientFactory, dockerClientFactory, getAnvilonixSecret }) {
  const router = Router();

  router.get('/api/instances', asyncHandler(async (_req, res) => {
    const sources = await getSourceStore().list();
    const results = await Promise.all(sources.map(async (source) => {
      const base = { sourceId: source.id, sourceName: source.name, sourceType: source.type };
      try {
        const raw = await getSourceStore().getRaw(source.id);
        const cred = decryptSecret(raw.credEnc, getAnvilonixSecret());
        const client = (source.type === 'docker' ? dockerClientFactory : incusClientFactory)({ ...source, ...cred });
        const instances = source.type === 'docker'
          ? (await client.listContainers()).map(normalizeDockerContainer)
          : (await client.listInstances()).map(normalizeIncusInstance);
        return { ...base, reachable: true, instances };
      } catch (e) {
        return { ...base, reachable: false, instances: [], error: e.expose ? e.message : 'unable to reach source' };
      }
    }));
    res.json({ sources: results });
  }));

  return router;
}
