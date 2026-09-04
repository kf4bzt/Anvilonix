export const remoteDir = (sourceId, instance) => `${sourceId}/${instance}/`;
export const remoteKey = (sourceId, instance, backup) => `${remoteDir(sourceId, instance)}${backup}.tar.gz`;

// The inverse of remoteKey() — used by the status API (Phase 6) to recover
// {sourceId, instance, name} from a key found by walking storage directly
// (listAll()), rather than from a caller who already knows those parts.
export function parseRemoteKey(key) {
  const parts = String(key || '').split('/');
  if (parts.length < 3) return null;
  const [sourceId, ...rest] = parts;
  const last = rest.pop();
  const name = last.replace(/\.tar\.gz$/, '');
  const instance = rest.join('/');
  if (!sourceId || !instance || !name) return null;
  return { sourceId, instance, name };
}
