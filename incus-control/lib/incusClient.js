// Interprets the Incus REST envelope over an injected transport.
// Envelope: { type: 'sync'|'async'|'error', metadata, operation, error, error_code, status_code }.
export function createIncusClient({ request }) {
  const operationWaitDeadlines = { headerTimeoutMs: null, totalTimeoutMs: null };
  const execWaitDeadlines = { headerTimeoutMs: 35_000, totalTimeoutMs: 40_000 };
  // Incus can block well past the generic default before even accepting the request
  // (e.g. starting an image pull/unpack synchronously), so slow-to-start operations
  // need their own generous header deadline for the initial POST.
  const createDeadlines = { headerTimeoutMs: 60_000, totalTimeoutMs: 65_000 };

  async function call(method, path, body, deadlines) {
    const { statusCode, json } = await request({ method, path, body, ...deadlines });
    if (json.type === 'error') {
      const e = new Error(json.error || `incus error ${statusCode}`);
      e.statusCode = json.error_code || statusCode || 500;
      e.expose = true; // Incus's own error text is safe and useful to surface
      throw e;
    }
    if (json.type === 'async' && json.operation) {
      const wait = await request({ method: 'GET', path: `${json.operation}/wait`, ...operationWaitDeadlines });
      const op = (wait.json && wait.json.metadata) || {};
      if (op.err || (op.status_code && op.status_code >= 400)) {
        // Incus operation status codes: 200 Success, 400 Failure, 401 Cancelled.
        // 401 here is "cancelled" (e.g. a duplicate request), NOT an auth failure.
        const e = new Error(op.err || (op.status_code === 401 ? 'operation was cancelled (a duplicate or superseded request)' : `operation failed (${op.status_code})`));
        e.statusCode = 502;
        e.expose = true; // Incus operation-failure text is safe and useful to surface
        throw e;
      }
      return op;
    }
    return json.metadata;
  }

  // GET that keeps the ETag, for later conditional writes (If-Match). A 412 on the write
  // means the object changed; callers report it and never retry.
  async function callVersion(path, key) {
    const { statusCode, json, headers } = await request({ method: 'GET', path });
    if (json.type === 'error') {
      const e = new Error(json.error || `incus error ${statusCode}`);
      e.statusCode = json.error_code || statusCode || 500; e.expose = true; throw e;
    }
    return { [key]: json.metadata, etag: headers?.etag || null };
  }

  async function callRawResponse(method, path) {
    const { statusCode, json, raw, headers } = await request({ method, path });
    if (json && json.type === 'error') {
      const e = new Error(json.error || `incus error ${statusCode}`);
      e.statusCode = json.error_code || statusCode || 500; e.expose = true; throw e;
    }
    if (statusCode >= 400) { const e = new Error(`incus error ${statusCode}`); e.statusCode = statusCode; throw e; }
    return { raw: raw || '', json, headers: headers || {} };
  }

  async function callRaw(method, path) {
    return (await callRawResponse(method, path)).raw;
  }

  const enc = encodeURIComponent;
  return {
    serverInfo: (target) => call('GET', target ? `/1.0?target=${enc(target)}` : '/1.0'),
    listInstances: () => call('GET', '/1.0/instances?recursion=2'),
    listMonitoringInstances: () => call('GET', '/1.0/instances?recursion=2&all-projects=true'),
    listImages: () => call('GET', '/1.0/images?recursion=1'),
    deleteImage: (fingerprint) => call('DELETE', `/1.0/images/${enc(fingerprint)}`),
    getImageAlias: (alias) => call('GET', `/1.0/images/aliases/${enc(alias)}`),
    getImage: (fingerprint) => call('GET', `/1.0/images/${enc(fingerprint)}`),
    publishImage: (body) => call('POST', '/1.0/images', body, createDeadlines),
    getInstance: (name) => call('GET', `/1.0/instances/${enc(name)}`),
    getInstanceState: (name) => call('GET', `/1.0/instances/${enc(name)}/state`),
    instanceAction: (name, action, opts = {}) =>
      call('PUT', `/1.0/instances/${enc(name)}/state`, { action, timeout: opts.timeout ?? 30, force: opts.force ?? false }),
    createInstance: (spec, target) => call('POST', target ? `/1.0/instances?target=${enc(target)}` : '/1.0/instances', spec, createDeadlines),
    deleteInstance: (name) => call('DELETE', `/1.0/instances/${enc(name)}`),
    renameInstance: (name, newName) => call('POST', `/1.0/instances/${enc(name)}`, { name: newName }),
    listSnapshots: (name) => call('GET', `/1.0/instances/${enc(name)}/snapshots?recursion=1`),
    getSnapshot: (name, snap) => call('GET', `/1.0/instances/${enc(name)}/snapshots/${enc(snap)}`),
    getSnapshotWithEtag: async (name, snap) => {
      const response = await callRawResponse('GET', `/1.0/instances/${enc(name)}/snapshots/${enc(snap)}`);
      return { snapshot: response.json?.metadata, etag: response.headers.etag };
    },
    updateSnapshotExpiry: (name, snap, expiresAt, etag) => {
      if (typeof etag !== 'string' || !etag || /[\r\n]/.test(etag)) throw new Error('Snapshot ETag is required');
      return call('PUT', `/1.0/instances/${enc(name)}/snapshots/${enc(snap)}`, { expires_at: expiresAt || '0001-01-01T00:00:00Z' }, { ifMatch: etag });
    },
    listOperations: () => call('GET', '/1.0/operations?recursion=1'),
    createSnapshot: (name, snap, stateful = false) => call('POST', `/1.0/instances/${enc(name)}/snapshots`, { name: snap, stateful }),
    deleteSnapshot: (name, snap) => call('DELETE', `/1.0/instances/${enc(name)}/snapshots/${enc(snap)}`),
    restoreCheckpoint: (name, snap) => call('PUT', `/1.0/instances/${enc(name)}`, { restore: snap, stateful: false }),
    restoreSnapshot: (name, snap) => call('PUT', `/1.0/instances/${enc(name)}`, { restore: snap }),
    patchInstance: (name, patch) => call('PATCH', `/1.0/instances/${enc(name)}`, patch),
    putInstance: (name, body) => call('PUT', `/1.0/instances/${enc(name)}`, body),
    // `target` fetches a specific cluster member's own hardware resources rather than
    // whichever member this client happens to be talking to — needed for per-member CPU
    // model info, since a clustered server's members can be physically different machines.
    getResources: (target) => call('GET', `/1.0/resources${target ? `?target=${enc(target)}` : ''}`),
    getCluster: () => call('GET', '/1.0/cluster'),
    listClusterMembers: () => call('GET', '/1.0/cluster/members?recursion=1'),
    getClusterMemberState: (name) => call('GET', `/1.0/cluster/members/${enc(name)}/state`),
    updateClusterMemberState: (name, action) => call('POST', `/1.0/cluster/members/${enc(name)}/state`, { action }),
    setServerConfig: (config) => call('PATCH', '/1.0', { config }),
    enableCluster: (serverName) => call('PUT', '/1.0/cluster', { server_name: serverName, enabled: true }),
    // A cluster join token is a LONG-RUNNING operation that stays "Running" until the
    // token is consumed or expires — so we must NOT /wait on it (that would block until
    // expiry and hang the request). The token struct is already present in the operation
    // metadata on the initial async response; read it immediately, like `incus cluster add`.
    createClusterMember: async (serverName) => {
      const { statusCode, json } = await request({ method: 'POST', path: '/1.0/cluster/members', body: { server_name: serverName } });
      if (json && json.type === 'error') {
        const e = new Error(json.error || `incus error ${statusCode}`);
        e.statusCode = json.error_code || statusCode || 500; e.expose = true;
        throw e;
      }
      return json && json.metadata; // the operation object; the token lives in .metadata
    },
    deleteClusterMember: (name, force = false) => call('DELETE', `/1.0/cluster/members/${enc(name)}${force ? '?force=1' : ''}`),
    moveInstance: (name, target, live = false) => call('POST', `/1.0/instances/${enc(name)}?target=${enc(target)}`, { migration: true, live }),
    listNetworks: () => call('GET', '/1.0/networks?recursion=1'),
    listStoragePools: () => call('GET', '/1.0/storage-pools?recursion=1'),
    storagePoolResources: (pool, target) => call('GET', `/1.0/storage-pools/${enc(pool)}/resources${target ? `?target=${enc(target)}` : ''}`),
    listMonitoringVolumes: (pool, target, recursion = 2) => call('GET', `/1.0/storage-pools/${enc(pool)}/volumes?recursion=${recursion}&all-projects=true${target ? `&target=${enc(target)}` : ''}`),
    listProfiles: () => call('GET', '/1.0/profiles?recursion=1'),
    createProfile: (body) => call('POST', '/1.0/profiles', body),
    getProfile: (name) => call('GET', `/1.0/profiles/${enc(name)}`),
    updateProfile: (name, body) => call('PUT', `/1.0/profiles/${enc(name)}`, body),
    deleteProfile: (name) => call('DELETE', `/1.0/profiles/${enc(name)}`),
    createNetwork: (body, target) => call('POST', `/1.0/networks${target ? `?target=${enc(target)}` : ''}`, body),
    getNetwork: (name) => call('GET', `/1.0/networks/${enc(name)}`),
    updateNetwork: (name, body) => call('PUT', `/1.0/networks/${enc(name)}`, body),
    deleteNetwork: (name) => call('DELETE', `/1.0/networks/${enc(name)}`),
    listNetworkForwards: (name) => call('GET', `/1.0/networks/${enc(name)}/forwards?recursion=1`),
    getInstanceVersion: (name) => callVersion(`/1.0/instances/${enc(name)}`, 'instance'),
    updateInstanceConditional: (name, body, etag) => call('PUT', `/1.0/instances/${enc(name)}`, body, { ifMatch: etag }),
    getProfileVersion: (name) => callVersion(`/1.0/profiles/${enc(name)}`, 'profile'),
    updateProfileConditional: (name, body, etag) => call('PUT', `/1.0/profiles/${enc(name)}`, body, { ifMatch: etag }),
    getVmRootVolumeVersion: (pool, name, target) => callVersion(`/1.0/storage-pools/${enc(pool)}/volumes/virtual-machine/${enc(name)}${target ? `?target=${enc(target)}` : ''}`, 'volume'),
    getNetworkLeases: (name) => call('GET', `/1.0/networks/${enc(name)}/leases`),
    listMemberNetworks: (target) => call('GET', `/1.0/networks?recursion=1${target ? `&target=${enc(target)}` : ''}`),
    getMemberNetwork: (name, target) => call('GET', `/1.0/networks/${enc(name)}${target ? `?target=${enc(target)}` : ''}`),
    // Forwards are keyed by listen address; `target` selects a cluster member's bridge forward.
    getNetworkForward: (name, listenAddress, target) => call('GET', `/1.0/networks/${enc(name)}/forwards/${enc(listenAddress)}${target ? `?target=${enc(target)}` : ''}`),
    createNetworkForward: (name, body, target) => call('POST', `/1.0/networks/${enc(name)}/forwards${target ? `?target=${enc(target)}` : ''}`, body),
    updateNetworkForward: (name, listenAddress, body, target) => call('PUT', `/1.0/networks/${enc(name)}/forwards/${enc(listenAddress)}${target ? `?target=${enc(target)}` : ''}`, body),
    deleteNetworkForward: (name, listenAddress, target) => call('DELETE', `/1.0/networks/${enc(name)}/forwards/${enc(listenAddress)}${target ? `?target=${enc(target)}` : ''}`),
    createStoragePool: (body, target) => call('POST', `/1.0/storage-pools${target ? `?target=${enc(target)}` : ''}`, body),
    // `target` reads/writes one cluster member's own config (e.g. size, which — like
    // source — can differ per member) rather than the pool's shared/merged view.
    getStoragePool: (name, target) => call('GET', `/1.0/storage-pools/${enc(name)}${target ? `?target=${enc(target)}` : ''}`),
    updateStoragePool: (name, body, target) => call('PUT', `/1.0/storage-pools/${enc(name)}${target ? `?target=${enc(target)}` : ''}`, body),
    deleteStoragePool: (name) => call('DELETE', `/1.0/storage-pools/${enc(name)}`),
    listLogs: (name) => call('GET', `/1.0/instances/${enc(name)}/logs`),
    getConsoleLog: (name) => callRaw('GET', `/1.0/instances/${enc(name)}/console`),
    getLogFile: (name, file) => callRaw('GET', `/1.0/instances/${enc(name)}/logs/${enc(file)}`),
    execNonInteractive: async (name, command) => {
      const { statusCode, json } = await request({ method: 'POST', path: `/1.0/instances/${enc(name)}/exec`, body: { command, 'wait-for-websocket': false, 'record-output': true, environment: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/usr/local/bin' } } });
      if (json.type === 'error') {
        const e = new Error(json.error || `incus error ${statusCode}`);
        e.statusCode = json.error_code || statusCode || 500; e.expose = true; throw e;
      }
      // Bound the wait — a hung guest command (e.g. a stuck package-manager lock) must not
      // block this /wait forever, since callers (the daily update scanner) await it
      // sequentially and a permanent hang would wedge the scanner's re-entrancy guard.
      const wait = await request({ method: 'GET', path: `${json.operation}/wait?timeout=30`, ...execWaitDeadlines });
      const op = (wait.json && wait.json.metadata) || {};
      const outputPath = op.metadata && op.metadata.output && op.metadata.output['1'];
      let stdout = '';
      if (outputPath) { const out = await request({ method: 'GET', path: outputPath }); stdout = out.raw || ''; }
      return { returnCode: (op.metadata && op.metadata.return) ?? null, stdout };
    },
  };
}
