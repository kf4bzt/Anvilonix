import { createHttpsTransport, createDockerCall } from './dockerTransport.js';

const enc = encodeURIComponent;

// stopContainer/startContainer treat 304 ("already stopped"/"already started")
// as success, not failure — matches Docker's own API semantics (confirmed
// against the Engine API spec this session) and mirrors how restoreBackup.js
// already treats Incus's equivalent "already stopped" case as non-fatal.
async function tolerating304(fn) {
  try { await fn(); }
  catch (e) { if (e.statusCode !== 304) throw e; }
}

export function makeDockerClient({ call, request }) {
  return {
    testConnection: () => call('GET', '/_ping'),
    listContainers: () => call('GET', '/containers/json', undefined, { query: { all: 'true' } }),
    inspectContainer: (name) => call('GET', `/containers/${enc(name)}/json`),
    stopContainer: (name) => tolerating304(() => call('POST', `/containers/${enc(name)}/stop`)),
    removeContainer: (name) => call('DELETE', `/containers/${enc(name)}`),
    startContainer: (name) => tolerating304(() => call('POST', `/containers/${enc(name)}/start`)),
    createContainer: (name, body) => call('POST', '/containers/create', body, { query: { name } }),
    createVolume: (name) => call('POST', '/volumes/create', { Name: name }),
    // Snapshots (Phase 11): Docker has no container-snapshot primitive, so a
    // snapshot is a `docker commit` to a locally tagged image — container
    // filesystem only, named volumes are not captured. listImages/removeImage
    // manage those tagged images; the label filter is how the snapshot list
    // and retention prune find "ours" among all images on the host.
    commitContainer: (name, repo, tag) => call('POST', '/commit', undefined, { query: { container: name, repo, tag } }),
    listImages: () => call('GET', '/images/json', undefined, { query: { all: 'true' } }),
    removeImage: (id) => call('DELETE', `/images/${enc(id)}`),
    putArchive: (name, path, stream) => call('PUT', `/containers/${enc(name)}/archive`, undefined, { stream, contentType: 'application/x-tar', query: { path } }),
    loadImage: (stream) => call('POST', '/images/load', undefined, { stream, contentType: 'application/x-tar' }),
    // Binary streaming reads — bypass call()'s JSON parsing entirely (same
    // split incusTransport.js already has between createIncusCall and
    // openPinnedStream), via request()'s explicit responseStream option.
    getArchive: async (name, path) => (await request({ method: 'GET', path: `/containers/${enc(name)}/archive`, query: { path }, responseStream: true })).stream,
    exportImage: async (image) => (await request({ method: 'GET', path: `/images/${enc(image)}/get`, responseStream: true })).stream,
  };
}

export function createDockerClientFactory() {
  return ({ host, port, ca, clientCert, clientKey }) => {
    const request = createHttpsTransport({ host, port, ca, clientCert, clientKey });
    const call = createDockerCall({ request });
    return makeDockerClient({ call, request });
  };
}
