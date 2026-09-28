// Executes an already-approved pending action (from either the Jarvis approve route or a
// GitOps drift approval) against a real Incus client. Extracted verbatim from
// routes/assistant.js's approve route so both callers share one execution path — a ticket/
// drift item's `kind` and its associated fields are exactly what was proposed at issue time,
// never re-derived here beyond the narrow re-fetches (e.g. update_instance_config) the
// original route already did for freshness.
import { recreateInstance } from './recreateInstance.js';
import { deleteInstanceWithStop } from './deleteInstance.js';
import { createNetworkWithRollback } from './createNetworkAction.js';
import { createStoragePoolWithRollback } from './createStoragePoolAction.js';
import { buildDevices } from './profileForm.js';
import { validateConfigEdit, mergeConfig } from './instanceConfig.js';

export async function executeApprovedAction(data, client) {
  if (data.kind === 'recreate_instance') return recreateInstance(data, client);
  if (data.kind === 'create_snapshot') {
    await client.createSnapshot(data.instance, data.snapshotName, false);
    return { status: 201, body: { ok: true, name: data.snapshotName, instance: data.instance } };
  }
  if (data.kind === 'delete_snapshot') {
    await client.deleteSnapshot(data.instance, data.snapshot);
    return { status: 200, body: { ok: true, name: data.snapshot, instance: data.instance } };
  }
  if (data.kind === 'restore_snapshot') {
    await client.restoreSnapshot(data.instance, data.snapshot);
    return { status: 200, body: { ok: true, name: data.snapshot, instance: data.instance } };
  }
  if (data.kind === 'start_instance' || data.kind === 'stop_instance' || data.kind === 'restart_instance') {
    const action = data.kind.replace('_instance', '');
    await client.instanceAction(data.instance, action);
    return { status: 200, body: { ok: true, name: data.instance, instance: data.instance } };
  }
  if (data.kind === 'delete_instance') {
    await deleteInstanceWithStop(client, data.instance);
    return { status: 200, body: { ok: true, name: data.instance } };
  }
  if (data.kind === 'set_instance_profiles') {
    await client.patchInstance(data.instance, { profiles: data.profiles });
    return { status: 200, body: { ok: true, name: data.instance } };
  }
  if (data.kind === 'update_instance_config') {
    // Re-fetch rather than trust anything cached on the ticket beyond the resolved intent —
    // the ticket can sit for a few minutes, and architecture/devices/profiles must reflect
    // the instance's actual current state, same as the direct Config dialog's own route.
    const inst = await client.getInstance(data.instance);
    const current = inst.config || {};
    const nextConfig = mergeConfig(current, data.intent);
    await client.putInstance(data.instance, {
      architecture: inst.architecture,
      config: nextConfig,
      devices: inst.devices,
      ephemeral: inst.ephemeral,
      profiles: inst.profiles,
      description: 'description' in data.intent ? data.intent.description : inst.description,
    });
    return { status: 200, body: { ok: true, name: data.instance } };
  }
  if (data.kind === 'create_network') {
    await createNetworkWithRollback(client, data.spec.type, data.spec.name, { description: data.spec.description, ...data.spec.values }, data.perMember || []);
    return { status: 201, body: { ok: true, name: data.spec.name } };
  }
  if (data.kind === 'create_storage_pool') {
    await createStoragePoolWithRollback(client, data.spec.driver, data.spec.name, { description: data.spec.description, ...data.spec.values }, data.perMember || []);
    return { status: 201, body: { ok: true, name: data.spec.name } };
  }
  if (data.kind === 'move_instance') {
    await client.moveInstance(data.instance, data.target, data.live === true);
    return { status: 200, body: { ok: true, name: data.instance } };
  }
  if (data.kind === 'evacuate_member' || data.kind === 'restore_member') {
    const action = data.kind === 'evacuate_member' ? 'evacuate' : 'restore';
    await client.updateClusterMemberState(data.member, action);
    return { status: 200, body: { ok: true, name: data.member } };
  }
  if (data.kind === 'create_profile') {
    const intent = validateConfigEdit({
      description: data.spec.description, cpu: data.spec.cpu, memory: data.spec.memory,
      cloudInitUserData: data.spec.cloudInitUserData, cloudInitVendorData: data.spec.cloudInitVendorData, cloudInitNetworkConfig: data.spec.cloudInitNetworkConfig,
      config: data.spec.config,
    });
    await client.createProfile({ name: data.spec.name, description: intent.description ?? data.spec.description ?? '', config: mergeConfig({}, intent), devices: buildDevices(data.spec.devices) });
    return { status: 201, body: { ok: true, name: data.spec.name } };
  }
  await client.createInstance(data.spec, data.target);
  return { status: 201, body: { ok: true, name: data.spec.name } };
}
