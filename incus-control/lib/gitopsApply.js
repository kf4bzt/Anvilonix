// Executes an already-validated drift item and performs the post-execution bookkeeping every
// approval path needs — shared by the human-driven approve route (routes/gitops.js) and the
// reconciler's opt-in auto-apply step (lib/gitopsReconciler.js), so both stay byte-identical in
// behavior rather than duplicating this sequence.
import { executeApprovedAction } from './executeApprovedAction.js';

export async function applyDriftItem(item, client, gitopsStore) {
  // executeApprovedAction throws on any Incus-side failure — consumeDrift/markManaged below
  // must never run in that case, so a thrown error propagates straight to the caller and the
  // item stays pending, available to retry, instead of being silently and permanently lost.
  const result = await executeApprovedAction(item, client);
  await gitopsStore.consumeDrift(item.id);
  if (item.kind === 'create_instance') await gitopsStore.markManaged(item.serverId, 'instances', item.spec.name);
  if (item.kind === 'create_profile') await gitopsStore.markManaged(item.serverId, 'profiles', item.spec.name);
  if (item.kind === 'delete_instance') await gitopsStore.unmarkManaged(item.serverId, 'instances', item.instance);
  if (item.kind === 'create_network') await gitopsStore.markManaged(item.serverId, 'networks', item.spec.name);
  if (item.kind === 'create_storage_pool') await gitopsStore.markManaged(item.serverId, 'storagePools', item.spec.name);
  return result;
}
