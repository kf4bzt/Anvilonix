// Shared by the direct UI's storage-pool-create route and Jarvis's
// create_storage_pool write tool, so both produce identical behavior.
// Extracted verbatim from what was previously inline in routes/resourceMgmt.js.
import { buildClusterCreate } from './storagePoolForm.js';

export async function createStoragePoolWithRollback(client, driver, name, sharedValues, perMember = []) {
  const plan = buildClusterCreate(driver, name, sharedValues, perMember);
  try {
    for (const step of plan) await client.createStoragePool(step.body, step.target);
  } catch (err) {
    await client.deleteStoragePool(name).catch(() => {}); // best-effort rollback of the pending pool
    throw err;
  }
}
