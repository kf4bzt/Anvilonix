export const remoteDir = (sourceId, instance) => `${sourceId}/${instance}/`;
export const remoteKey = (sourceId, instance, backup) => `${remoteDir(sourceId, instance)}${backup}.tar.gz`;
