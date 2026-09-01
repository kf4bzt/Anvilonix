// Human-readable proposal description + rollback guidance for create_instance/create_profile
// actions — shared by the Jarvis write-tool proposal path (routes/assistant.js) and the
// GitOps reconciler (lib/gitopsReconciler.js), so an approved action reads identically no
// matter which proposer issued it. Extracted verbatim from what was previously local,
// unexported functions in routes/assistant.js.
export function describeCreateAction(spec, serverName, target) {
  const kind = spec.type === 'virtual-machine' ? 'virtual machine' : 'container';
  const image = spec.image || spec.imageFingerprint;
  const profilesNote = spec.profiles && spec.profiles.length ? ` with profile(s) ${spec.profiles.join(', ')}` : '';
  const targetNote = target ? ` (member ${target})` : '';
  return `Create ${kind} "${spec.name}" on ${serverName}${targetNote} using ${image}${profilesNote}`;
}

export function describeCreateProfileAction(name, serverName) {
  return `Create profile "${name}" on ${serverName}`;
}

// Rollback guidance shown alongside a pending action's description, before a human
// approves it — how to undo this specific action if it turns out to be wrong.
export function rollbackForCreateInstance(name, serverName) {
  return `To undo: delete instance "${name}" on ${serverName}.`;
}

export function rollbackForCreateProfile(name, serverName) {
  return `To undo: delete profile "${name}" on ${serverName} (only possible while no instance uses it yet).`;
}

export function describeCreateNetworkAction(type, name, serverName) {
  return `Create ${type} network "${name}" on ${serverName}`;
}

export function describeCreateStoragePoolAction(driver, name, serverName) {
  return `Create ${driver} storage pool "${name}" on ${serverName}`;
}

export function rollbackForCreateNetwork(name, serverName) {
  return `To undo: delete network "${name}" on ${serverName}.`;
}

export function rollbackForCreateStoragePool(name, serverName) {
  return `To undo: delete storage pool "${name}" on ${serverName} (only possible while nothing is using it yet).`;
}
