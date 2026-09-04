// Normalizes each collector's raw instance-listing shape to one common view
// {name, type, status, ...} for the /api/instances inventory (Phase 7) —
// the two underlying client methods (Incus's listInstances(), Docker's
// listContainers()) already existed unused since earlier phases.

// `member` is the Incus cluster member this instance actually runs on
// (location), distinct from the source itself: a clustered source is one
// "host" registration in Anvilonix but many physical machines underneath.
export function normalizeIncusInstance(inst) {
  const location = inst.location;
  return {
    name: inst.name || '',
    type: inst.type || '',
    status: inst.status || '',
    member: location && location !== 'none' ? location : '',
  };
}

// Docker always prefixes a container's name with '/' in this endpoint's
// response (an artifact of Docker's historical link-naming support) — strip
// it so the displayed name matches what `docker ps`/the user actually typed.
export function normalizeDockerContainer(c) {
  const rawName = (c.Names && c.Names[0]) || '';
  return {
    name: rawName.replace(/^\//, ''),
    type: 'docker',
    status: c.State || '',
    image: c.Image || '',
  };
}
