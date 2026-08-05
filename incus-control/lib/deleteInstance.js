// Shared by the direct UI's delete-instance route and Jarvis's delete_instance
// write tool, so both produce identical behavior — Jarvis cannot propose
// anything the direct route wouldn't also do. Extracted verbatim from what
// was previously inline in routes/instances.js.
export async function deleteInstanceWithStop(client, name) {
  // Incus refuses to delete a running instance; stop it first so delete works regardless of state.
  const inst = await client.getInstance(name);
  if (inst && inst.status === 'Running') {
    // An OCI/app container whose process has exited can still report status "Running"
    // while Incus already considers it stopped, so force-stop throws "already stopped".
    // That's fine — it IS stopped — so swallow that and proceed to delete. Re-throw
    // anything else (e.g. a genuinely un-stoppable instance).
    try {
      await client.instanceAction(name, 'stop', { force: true });
    } catch (err) {
      if (!/already stopped/i.test((err && err.message) || '')) throw err;
    }
  }
  return client.deleteInstance(name);
}
