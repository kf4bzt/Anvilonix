// All error text is deliberately fixed: upstream errors may echo account configuration.
const activeRecreations = new Set();
export async function recreateInstance(data, client) {
  const key = JSON.stringify([data.serverId, data.spec.name]);
  if (activeRecreations.has(key)) throw Error('Recreation is already in progress for this instance. Check its state before retrying.');
  activeRecreations.add(key);
  try { return await performRecreation(data, client); }
  finally { activeRecreations.delete(key); }
}

async function performRecreation(data, client) {
  let stage = 'validation';
  try {
    const current = await client.getInstance(data.spec.name);
    if (!data.existingUuid || current.config?.['volatile.uuid'] !== data.existingUuid) throw Error('changed identity');
    if (current.config?.['security.protection.delete'] === 'true' || current.expanded_config?.['security.protection.delete'] === 'true') throw Error('protected');
    if (!['Running', 'Stopped'].includes(current.status)) throw Error('unsupported state');
    stage = 'stop';
    if (current.status === 'Running') await client.instanceAction(data.spec.name, 'stop', { force: true });
    // Recheck identity immediately before the destructive operation.
    const stopped = await client.getInstance(data.spec.name);
    if (stopped.config?.['volatile.uuid'] !== data.existingUuid || stopped.status !== 'Stopped') throw Error('state changed');
    stage = 'delete';
    await client.deleteInstance(data.spec.name); // Client waits for the Incus operation.
    stage = 'verify deletion';
    const remaining = await client.listInstances();
    if (!Array.isArray(remaining) || remaining.some(instance => instance.name === data.spec.name)) throw Error('still exists');
    stage = 'create';
    await client.createInstance(data.spec, data.target);
    return { status: 201, body: { ok: true, name: data.spec.name, recreated: true, message: 'Original instance deleted; replacement created stopped.' } };
  } catch {
    const outcomes = {
      validation: 'No changes were made. The original identity, state, or deletion protection could not be validated.',
      stop: 'The original may have been stopped. Deletion and replacement creation were not attempted.',
      delete: 'The original may have been deleted. Replacement creation was not attempted.',
      'verify deletion': 'Deletion returned successfully, but absence could not be verified. Replacement creation was not attempted.',
      create: 'The original was deleted. Replacement creation failed or its outcome is unknown. Check instance state before any retry; restoring the original requires an independent backup.',
    };
    throw Error(`Recreation stopped at ${stage}. ${outcomes[stage]}`);
  }
}
