// Shared by the direct UI's network-create route and Jarvis's create_network
// write tool, so both produce identical behavior. Extracted verbatim from
// what was previously inline in routes/resourceMgmt.js.
import { buildNetworkCluster } from './networkForm.js';

export async function createNetworkWithRollback(client, type, name, sharedValues, perMember = []) {
  const plan = buildNetworkCluster(type, name, sharedValues, perMember);
  try {
    for (const step of plan) await client.createNetwork(step.body, step.target);
  } catch (err) {
    await client.deleteNetwork(name).catch(() => {}); // best-effort rollback of the pending network
    throw err;
  }
}
