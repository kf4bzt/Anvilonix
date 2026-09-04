# Anvilonix Backups Phase 5 — Docker Collector Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Back up and restore containers on standalone Docker Engine hosts —
the second collector, alongside Incus. Docker has no native backup primitive
at all (unlike Incus's own `backups` API), so this whole phase is built from
Docker's actual Engine API, researched fresh this session (WebSearch/WebFetch
against `moby/moby`'s own OpenAPI spec, `api/swagger.yaml` — citations inline).

## Researched: how this actually has to work

- **No helper container needed.** `GET /containers/{id}/archive?path=<dir>`
  returns a tar of any path in a container's filesystem — the API description
  is just *"a tar archive of a resource in the filesystem of container id"*,
  with no requirement that the container be running. `PUT
  /containers/{id}/archive?path=<dir>` extracts a tar into a container the
  same way, also state-independent. This directly replaces the original
  design-spec sketch of *"a helper container per named volume"* — Docker
  already does this natively per-container.
- **Mount shape** (`GET /containers/{id}/json` → `.Mounts[]`): `{Type,
  Name, Source, Destination, ...}`. `Type: "volume"` + `Name` (the volume
  name) + `Destination` (the in-container path to archive) is exactly what's
  needed to back up every named volume a container uses.
- **Image export/import:** `GET /images/{name}/get` → tar; `POST
  /images/load` ← tar. Same shape as `docker save`/`docker load`.
- **Container recreation:** `POST /containers/create`'s body is (almost)
  exactly the shape of an inspect response's `.Config` + `.HostConfig` —
  confirmed against the spec's own example, which nests `HostConfig` fields
  (`Binds`, restart policy, etc.) alongside top-level `Config` fields (`Image`,
  `Env`, `Cmd`, `Labels`, ...). Restore copies a **deliberately scoped
  subset** of these fields from the saved inspect JSON, not the whole payload
  verbatim — inspect responses carry read-only/derived fields `create` doesn't
  accept.
- **No async-operation envelope.** Unlike Incus, `start`/`stop`/`create` are
  plain synchronous HTTP responses (`204`, or `201` + `{Id, Warnings}`) — no
  polling logic to port from `createIncusCall`. Errors are a flat `{message:
  "..."}` body (confirmed against the spec's shared `ErrorResponse`
  definition).
- **mTLS shape differs from Incus's.** Incus servers are typically
  self-signed, pinned by fingerprint. Docker's own TLS convention (confirmed
  via `dockerd`'s `--tlsverify --tlscacert --tlscert --tlskey` flags) is
  proper CA-based verification: the daemon presents a cert signed by a CA the
  client trusts, and the client presents a cert signed by the same CA. A
  Docker source therefore stores `{host, port, ca, clientCert, clientKey}`,
  not `{apiUrl, fingerprint, ...}` — genuinely different shape from an Incus
  source, not a copy-paste.

## Architecture: the packaging problem, and why it's solved with staged temp files

Tar's own format requires an entry's size in its header *before* the file
data — confirmed against `tar-stream`'s own docs (the library this project
already leans on the `minio`/`ssh2-sftp-client` precedent to reach for rather
than hand-rolling): `pack.entry({name, size}, cb)` needs `size` upfront: you
cannot pipe a stream of unknown length directly into an entry. But a volume's
archive tar (streamed live from Docker) has unknown size until it's fully
read. Buffering it in memory to learn the size would be exactly the
unsafe-for-large-backups pattern this project has avoided since Phase 1's
`performBackup`.

The resolution: each component (inspect JSON, each volume's tar, the optional
image tar) is **staged to a local temp file first** (on the same PVC
`storageTarget` already lives on — a scratch subdirectory, not `/tmp`, since
volumes can be large), `stat`'d for its real size, then streamed *from that
file* into a `tar-stream` entry. The combined tar is gzipped and handed to
`storageTarget.upload()` exactly the same way an Incus backup is — from
`routes/backups.js`'s perspective, a Docker backup is just another stream
under the same `remoteKey(sourceId, instance, backupName)`. List, download,
delete, and remote-target copy/retention (Phases 1–3) need **zero changes** —
they already only ever touch `storageTarget`, never the source. This is
exactly the payoff of Phase 1's original "local storage is the sole source of
truth" decision.

```
backup.tar.gz (what actually lands in storageTarget, same as an Incus backup)
├── inspect.json          — full `docker inspect` output
├── volumes/<name>.tar     — one raw tar per named volume (Type: "volume")
└── image.tar              — optional, only when includeImage was requested
```

## Global Constraints

- Only **named volumes** (`Type: "volume"`) are backed up — bind mounts
  reference host paths outside any container's control and are out of scope,
  matching how a "container backup" is scoped everywhere else in this space.
- `create`/`restore` are the only operations that touch the live source
  (list/download/delete/remote-copy already don't). This means Task 5's
  entire job is a small dispatch at exactly two call sites in
  `routes/backups.js` and one in `server.js`'s scheduler composition — not a
  wide refactor.
- Staged temp files are cleaned up in a `finally`, on both success and
  failure.
- Restore's failure posture mirrors Phase 4's Incus restore exactly: stopping/
  removing an existing same-name container is attempted, volume recreation
  and container recreation are hard requirements, image load (if bundled) is
  hard, and nothing starts until data is in place.
- No real Docker daemon in any test — fake `client`/`storageTarget`
  throughout, same discipline as every prior phase.
- Full suite green + `node --check public/app.js server.js` before deploy.

---

### Task 1: Docker mTLS transport + client

**Files:** Create `lib/dockerTransport.js`, `lib/dockerClient.js`; Test:
`test/dockerTransport.test.js`, `test/dockerClient.test.js`

- [ ] **Step 1: Write the failing transport test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDockerCall } from '../lib/dockerTransport.js';

test('createDockerCall returns parsed JSON on 2xx', async () => {
  const request = async () => ({ statusCode: 200, json: { Id: 'abc' } });
  const call = createDockerCall({ request });
  assert.deepEqual(await call('GET', '/containers/abc/json'), { Id: 'abc' });
});

test('createDockerCall throws Docker\'s own {message} on a non-2xx response', async () => {
  const request = async () => ({ statusCode: 404, json: { message: 'No such container: abc' } });
  const call = createDockerCall({ request });
  await assert.rejects(() => call('GET', '/containers/abc/json'), /No such container/);
});

test('createDockerCall passes a stream + extra headers through to request() unchanged', async () => {
  const seen = [];
  const request = async (req) => { seen.push(req); return { statusCode: 200, json: {} }; };
  const call = createDockerCall({ request });
  const fakeStream = { fake: 'stream' };
  await call('PUT', '/containers/abc/archive', undefined, { stream: fakeStream, contentType: 'application/x-tar', query: { path: '/data' } });
  assert.equal(seen[0].stream, fakeStream);
  assert.equal(seen[0].query.path, '/data');
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement `lib/dockerTransport.js`** — a from-scratch pinned
mTLS transport, CA-verified rather than fingerprint-pinned (`rejectUnauthorized:
true` with the source's own `ca`, unlike Incus's self-signed-and-pinned
approach), reusing the stream/JSON dual-body shape `incusTransport.js`'s
`createHttpsTransport` already established in Phase 4:

```js
import https from 'node:https';
import { URL } from 'node:url';

// Docker's own TLS convention (dockerd --tlsverify/--tlscacert/--tlscert/
// --tlskey) is proper CA verification, not fingerprint pinning the way
// Incus's typically self-signed servers need — rejectUnauthorized stays
// true, validated against the source's own trusted CA cert.
export function createHttpsTransport({ host, port = 2376, ca, clientCert, clientKey }) {
  return function request({ method, path, body, stream, query, headers: extraHeaders, contentType }) {
    return new Promise((resolve, reject) => {
      const qs = query ? `?${new URLSearchParams(query)}` : '';
      const data = body ? JSON.stringify(body) : null;
      const req = https.request({
        host, port, path: `${path}${qs}`, method,
        ca, cert: clientCert, key: clientKey, rejectUnauthorized: true,
        headers: { 'content-type': contentType || 'application/json', ...(data ? { 'content-length': Buffer.byteLength(data) } : {}), ...extraHeaders },
      }, (res) => {
        if (contentType === undefined && (res.headers['content-type'] || '').includes('application/json') === false && res.statusCode < 300) {
          // Binary response (archive/image export) — caller wants the raw stream.
          return resolve({ statusCode: res.statusCode, stream: res });
        }
        let raw = '';
        res.setEncoding('utf8');
        res.on('data', (c) => { raw += c; });
        res.on('error', (err) => { err.statusCode = 502; err.expose = true; reject(err); });
        res.on('end', () => { let json; try { json = raw ? JSON.parse(raw) : {}; } catch { json = {}; } resolve({ statusCode: res.statusCode, json, raw }); });
      });
      req.on('error', (err) => { err.statusCode = 502; err.expose = true; err.message = `cannot reach Docker host: ${err.message}`; reject(err); });
      if (stream) { stream.on('error', reject); stream.pipe(req); }
      else { if (data) req.write(data); req.end(); }
    });
  };
}

export function createDockerCall({ request }) {
  return async function call(method, path, body, extra = {}) {
    const { statusCode, json } = await request({ method, path, body, ...extra });
    if (statusCode >= 400) {
      const e = new Error((json && json.message) || `docker error ${statusCode}`);
      e.statusCode = statusCode; e.expose = true;
      throw e;
    }
    return json;
  };
}
```

(Note vs. Task 3/4 plan-time refinement: binary GET responses — archive
export, image export — are handled by a **separate** streaming path, not
threaded through `call()`'s JSON parsing; see Step 5's `getArchive`/
`exportImage`, which use `request()` directly and check `statusCode` without
JSON-decoding a tar stream.)

- [ ] **Step 4: Run to verify it passes.**

- [ ] **Step 5: Write the failing client test**

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeDockerClient } from '../lib/dockerClient.js';

test('inspectContainer/listContainers/stop/remove/start hit the right paths', async () => {
  const calls = [];
  const client = makeDockerClient({ call: async (method, path, body, extra) => { calls.push({ method, path, body, extra }); return {}; } });
  await client.listContainers();
  await client.inspectContainer('web-01');
  await client.stopContainer('web-01');
  await client.removeContainer('web-01');
  await client.startContainer('web-01');
  assert.deepEqual(calls.map((c) => `${c.method} ${c.path}`), [
    'GET /containers/json',
    'GET /containers/web-01/json',
    'POST /containers/web-01/stop',
    'DELETE /containers/web-01',
    'POST /containers/web-01/start',
  ]);
  assert.deepEqual(calls[0].extra.query, { all: 'true' });
});

test('createContainer/createVolume post the right bodies', async () => {
  const calls = [];
  const client = makeDockerClient({ call: async (method, path, body, extra) => { calls.push({ method, path, body, extra }); return { Id: 'new-id' }; } });
  await client.createContainer('web-01', { Image: 'nginx' });
  await client.createVolume('web-01-data');
  assert.equal(calls[0].path, '/containers/create');
  assert.equal(calls[0].extra.query.name, 'web-01');
  assert.deepEqual(calls[0].body, { Image: 'nginx' });
  assert.equal(calls[1].path, '/volumes/create');
  assert.equal(calls[1].body.Name, 'web-01-data');
});
```

- [ ] **Step 6: Run to verify it fails.**

- [ ] **Step 7: Implement `lib/dockerClient.js`**

```js
const enc = encodeURIComponent;

export function makeDockerClient({ call, request }) {
  return {
    testConnection: () => call('GET', '/_ping'),
    listContainers: () => call('GET', '/containers/json', undefined, { query: { all: 'true' } }),
    inspectContainer: (name) => call('GET', `/containers/${enc(name)}/json`),
    stopContainer: (name) => call('POST', `/containers/${enc(name)}/stop`).catch((e) => { if (e.statusCode !== 304) throw e; }),
    removeContainer: (name) => call('DELETE', `/containers/${enc(name)}`),
    startContainer: (name) => call('POST', `/containers/${enc(name)}/start`).catch((e) => { if (e.statusCode !== 304) throw e; }),
    createContainer: (name, body) => call('POST', '/containers/create', body, { query: { name } }),
    createVolume: (name) => call('POST', '/volumes/create', { Name: name }),
    // Binary streaming — bypass call()'s JSON parsing, same split incusTransport.js
    // already has between createIncusCall (JSON) and openPinnedStream (binary).
    getArchive: async (name, path) => (await request({ method: 'GET', path: `/containers/${enc(name)}/archive`, query: { path } })).stream,
    putArchive: (name, path, stream) => call('PUT', `/containers/${enc(name)}/archive`, undefined, { stream, contentType: 'application/x-tar', query: { path } }),
    exportImage: async (image) => (await request({ method: 'GET', path: `/images/${enc(image)}/get` })).stream,
    loadImage: (stream) => call('POST', '/images/load', undefined, { stream, contentType: 'application/x-tar' }),
  };
}

export function createDockerClientFactory() {
  return ({ host, port, ca, clientCert, clientKey }) => {
    const request = createHttpsTransport({ host, port, ca, clientCert, clientKey });
    const call = createDockerCall({ request });
    return makeDockerClient({ call, request });
  };
}
```

- [ ] **Step 8: Run to verify it passes; run the full suite; commit.**

---

### Task 2: `dockerBackup()` packaging

**Files:** Create `lib/dockerBackup.js`; Test: `test/dockerBackup.test.js`
(add `tar-stream` dependency)

- [ ] **Step 1: `npm install tar-stream`**

- [ ] **Step 2: Write the failing test** (fake `client` returning small fixed
streams; asserts the uploaded tar.gz, once gunzipped and untarred, contains
exactly `inspect.json` + one `volumes/<name>.tar` per volume mount)

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { createGunzip } from 'node:zlib';
import tar from 'tar-stream';
import { dockerBackup } from '../lib/dockerBackup.js';

async function untarAll(gzStream) {
  const extract = tar.extract();
  const files = {};
  gzStream.pipe(createGunzip()).pipe(extract);
  for await (const entry of extract) {
    const chunks = [];
    for await (const c of entry) chunks.push(c);
    files[entry.header.name] = Buffer.concat(chunks);
  }
  return files;
}

test('packages inspect.json + one tar per named volume mount', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-dbk-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const client = {
    inspectContainer: async () => ({ Id: 'abc', Config: { Image: 'nginx' }, Mounts: [
      { Type: 'volume', Name: 'web-01-data', Destination: '/data' },
      { Type: 'bind', Source: '/host/x', Destination: '/x' }, // must be skipped
    ] }),
    getArchive: async (name, path) => Readable.from([`fake tar for ${path}`]),
  };
  let uploadedStream;
  const storageTarget = { upload: async (stream) => { uploadedStream = stream; } };
  await dockerBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'backup-1', client, storageTarget, tmpDir: dir });
  const files = await untarAll(uploadedStream);
  assert.ok(files['inspect.json']);
  assert.deepEqual(JSON.parse(files['inspect.json']).Config, { Image: 'nginx' });
  assert.equal(files['volumes/web-01-data.tar'].toString(), 'fake tar for /data');
  assert.equal(Object.keys(files).length, 2); // no image.tar (includeImage not requested), no bind mount
});

test('includeImage:true also bundles image.tar', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-dbk2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const client = {
    inspectContainer: async () => ({ Config: { Image: 'nginx' }, Mounts: [] }),
    getArchive: async () => Readable.from(['x']),
    exportImage: async () => Readable.from(['fake image tar']),
  };
  let uploadedStream;
  const storageTarget = { upload: async (stream) => { uploadedStream = stream; } };
  await dockerBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'backup-1', client, storageTarget, tmpDir: dir, includeImage: true });
  const files = await untarAll(uploadedStream);
  assert.equal(files['image.tar'].toString(), 'fake image tar');
});

test('cleans up staged temp files on success', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-dbk3-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const client = { inspectContainer: async () => ({ Config: {}, Mounts: [{ Type: 'volume', Name: 'v', Destination: '/d' }] }), getArchive: async () => Readable.from(['x']) };
  const storageTarget = { upload: async (stream) => { for await (const _ of stream); } };
  await dockerBackup({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'backup-1', client, storageTarget, tmpDir: dir });
  const { readdir } = await import('node:fs/promises');
  assert.deepEqual(await readdir(dir), []);
});
```

- [ ] **Step 3: Run to verify it fails.**

- [ ] **Step 4: Implement `lib/dockerBackup.js`**

```js
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { writeFile, unlink, stat } from 'node:fs/promises';
import { createReadStream, createWriteStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import tar from 'tar-stream';
import { remoteKey } from './remoteKey.js';

// Tar requires an entry's size upfront (its header precedes the data) — a
// volume's archive stream has unknown size until fully read, so each piece
// is staged to a local temp file first (never buffered in memory; volumes
// can be large, same discipline performBackup.js already established for
// Incus exports).
export async function dockerBackup({ source, instance, backupName, client, storageTarget, tmpDir, includeImage = false }) {
  const inspect = await client.inspectContainer(instance);
  const volumeMounts = (inspect.Mounts || []).filter((m) => m.Type === 'volume');
  const staged = [];

  try {
    const inspectPath = join(tmpDir, `${randomUUID()}.json`);
    await writeFile(inspectPath, JSON.stringify(inspect, null, 2));
    staged.push({ entryName: 'inspect.json', path: inspectPath });

    for (const mount of volumeMounts) {
      const volPath = join(tmpDir, `${randomUUID()}.tar`);
      await pipeline(await client.getArchive(instance, mount.Destination), createWriteStream(volPath));
      staged.push({ entryName: `volumes/${mount.Name}.tar`, path: volPath });
    }

    if (includeImage) {
      const imgPath = join(tmpDir, `${randomUUID()}.tar`);
      await pipeline(await client.exportImage(inspect.Config.Image), createWriteStream(imgPath));
      staged.push({ entryName: 'image.tar', path: imgPath });
    }

    const pack = tar.pack();
    const gzip = createGzip();
    pack.pipe(gzip);
    const key = remoteKey(source.id, instance, backupName);
    const uploadPromise = storageTarget.upload(gzip, key);
    for (const f of staged) {
      const { size } = await stat(f.path);
      await new Promise((resolve, reject) => {
        const entry = pack.entry({ name: f.entryName, size }, (err) => (err ? reject(err) : resolve()));
        createReadStream(f.path).pipe(entry);
      });
    }
    pack.finalize();
    await uploadPromise;
    const { size: bytes } = await storageTarget.stat(key);
    return { name: backupName, bytes };
  } finally {
    for (const f of staged) await unlink(f.path).catch(() => {});
  }
}
```

- [ ] **Step 5: Run to verify it passes; run the full suite; commit.**

---

### Task 3: `dockerRestore()` unpacking

**Files:** Create `lib/dockerRestore.js`; Test: `test/dockerRestore.test.js`

- [ ] **Step 1: Write the failing test** (mirrors `restoreBackup.test.js`'s
shape: fake client, assert the call sequence — stop/remove existing, create
volumes, create container from the saved Config/HostConfig, inject each
volume's data, start)

```js
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, PassThrough } from 'node:stream';
import { createGzip } from 'node:zlib';
import tar from 'tar-stream';
import { dockerRestore } from '../lib/dockerRestore.js';

async function fakeBackupTar({ inspect, volumes }) {
  const pack = tar.pack();
  pack.entry({ name: 'inspect.json' }, JSON.stringify(inspect));
  for (const [name, content] of Object.entries(volumes)) pack.entry({ name: `volumes/${name}.tar` }, content);
  pack.finalize();
  const gz = new PassThrough();
  pack.pipe(createGzip()).pipe(gz);
  return gz;
}

test('stops/removes an existing container, recreates volumes + container, injects data, starts', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-drestore-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  const inspect = { Config: { Image: 'nginx', Env: ['A=1'] }, HostConfig: { Binds: [] }, Mounts: [{ Type: 'volume', Name: 'web-01-data', Destination: '/data' }] };
  const client = {
    inspectContainer: async () => { calls.push('inspect-check'); return {}; },
    stopContainer: async () => { calls.push('stop'); },
    removeContainer: async () => { calls.push('remove'); },
    createVolume: async (name) => { calls.push(`create-volume ${name}`); },
    createContainer: async (name, body) => { calls.push(`create-container ${name} ${body.Image}`); return { Id: 'new-id' }; },
    putArchive: async (id, path, stream) => { calls.push(`put-archive ${id} ${path}`); for await (const _ of stream); },
    startContainer: async (id) => { calls.push(`start ${id}`); },
  };
  const storageTarget = { download: async () => fakeBackupTar({ inspect, volumes: { 'web-01-data': 'fake vol data' } }) };
  await dockerRestore({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'backup-1', client, storageTarget, tmpDir: dir });
  assert.deepEqual(calls, [
    'inspect-check', 'stop', 'remove',
    'create-volume web-01-data',
    'create-container web-01 nginx',
    'put-archive new-id /data',
    'start new-id',
  ]);
});

test('when no existing container: skips stop/remove', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'anv-drestore2-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [];
  const inspect = { Config: { Image: 'nginx' }, HostConfig: {}, Mounts: [] };
  const client = {
    inspectContainer: async () => { const e = new Error('no such container'); e.statusCode = 404; throw e; },
    stopContainer: async () => { calls.push('stop'); },
    removeContainer: async () => { calls.push('remove'); },
    createContainer: async (name) => { calls.push(`create ${name}`); return { Id: 'new-id' }; },
    startContainer: async () => { calls.push('start'); },
  };
  const storageTarget = { download: async () => fakeBackupTar({ inspect, volumes: {} }) };
  await dockerRestore({ source: { id: 'src-1' }, instance: 'web-01', backupName: 'backup-1', client, storageTarget, tmpDir: dir });
  assert.deepEqual(calls, ['create web-01', 'start']);
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement `lib/dockerRestore.js`** — unpack the combined
archive to staged temp files (same reasoning as Task 2: tar extraction is
naturally streamed per-entry, no full-archive buffering needed), load the
image first if bundled, stop/remove any existing same-name container
(best-effort on the existence check, hard on remove itself — same posture
`restoreBackup.js` established for Incus), recreate each named volume, create
the container from a **deliberately scoped** subset of the saved `Config`/
`HostConfig` (`Image`, `Env`, `Cmd`, `Entrypoint`, `Labels`, `WorkingDir`,
`ExposedPorts`, `HostConfig.Binds`, `HostConfig.PortBindings`,
`HostConfig.RestartPolicy` — not the full inspect payload verbatim, which
carries read-only/derived fields `create` doesn't accept), inject each
volume's data via `putArchive`, then start.

- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

---

### Task 4: Docker source registration

**Files:** Modify `routes/sources.js`; Test: extend `test/routes-sources.test.js`

- [ ] **Step 1: Write the failing test**

```js
test('admin can register a docker source with its own field shape', async (t) => {
  const app = await withApp(t);
  const agent = await loggedInAgent(app);
  const res = await agent.post('/api/sources').send({ name: 'docker-01', type: 'docker', host: '192.168.1.50', port: 2376, ca: '-----BEGIN CERTIFICATE-----...', clientCert: 'c', clientKey: 'k' });
  assert.equal(res.status, 200);
  assert.equal(res.body.source.type, 'docker');
  assert.equal(res.body.source.clientCert, undefined);
});
```

- [ ] **Step 2: Run to verify it fails** (current validation only accepts
`type === 'incus'`).

- [ ] **Step 3: Update `routes/sources.js`'s POST handler** to accept
`'docker'` alongside `'incus'`, storing the Docker-shaped fields (`host`,
`port`, `ca` alongside `clientCert`/`clientKey` in the encrypted secret) the
same write-only way Incus sources already work — `getRaw()`/`get()` split
unchanged, just a wider accepted `type` and a type-conditional required-field
check (`apiUrl`/`fingerprint` for incus; `host` for docker).

- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

---

### Task 5: Dispatch create/restore by `source.type`

**Files:** Modify `routes/backups.js`, `server.js`

- [ ] **Step 1: Write the failing test** (a docker-typed source's POST
`.../backups` calls `dockerBackup`-shaped behavior, not `performBackup`)

```js
test('POST .../backups on a docker source uses the docker collector, not performBackup', async (t) => {
  // register a type:'docker' source, POST .../instances/web-01/backups,
  // assert via a fake dockerClientFactory that inspectContainer/getArchive
  // were called rather than the incus fake's createBackup.
});
```

- [ ] **Step 2: Run to verify it fails.**

- [ ] **Step 3: Implement the dispatch** — in the POST create route and the
restore route, branch once on `ctx.source.type`: `'incus'` keeps calling
`performBackup`/`restoreBackup` exactly as today; `'docker'` calls
`dockerBackup`/`dockerRestore` with a `dockerClientFactory`-built client
instead of `incusClientFactory`. `server.js`'s scheduler composition
(`runScheduledBackup`) gets the same one-line branch. List/download/delete/
copy-to-remote/retention routes and logic are **untouched** — they only ever
read `storageTarget`.

- [ ] **Step 4: Run to verify it passes; run the full suite; commit.**

---

### Task 6: UI — Docker source fields

**Files:** Modify `public/index.html`, `public/app.js`; Test: extend
`test/public-app.test.js`

- [ ] **Step 1:** Add a `type` selector to `#add-source-form` (Incus/Docker),
toggling field groups exactly like the existing S3/SFTP target-type toggle in
`#add-target-form` — Incus fields (apiUrl/fingerprint/clientCert/clientKey)
vs. Docker fields (host/port/ca/clientCert/clientKey).

- [ ] **Step 2:** Update the add-source submit handler to build the right
body shape per selected type.

- [ ] **Step 3:** String-assertion test, run, commit.

---

### Task 7: Deploy + live Docker collector test

**Files:** none (operational)

- [ ] **Step 1: Full suite green** — `npm test`.
- [ ] **Step 2: Build, push, deploy** — next `anvilonix-backups:vN`, push,
  bump `k8s/anvilonix-backups/deployment.yaml`, push `main`, ArgoCD
  hard-refresh, poll for `1/1 Running`.
- [ ] **Step 3: Live check.** Needs a real Docker Engine host with mTLS
  configured (`dockerd --tlsverify --tlscacert --tlscert --tlskey`) — ask the
  user whether one is available. If so: register it as a source, back up a
  real disposable container with a named volume, restore it, verify the
  volume data survived. If not, defer — same pattern already used for Phase
  3's S3/SFTP live check.
- [ ] **Step 4: Update memory** — Phase 5 (Docker collector) shipped at
  `vN`. Note for Phase 6: the status API just needs to read across both
  collector types uniformly via the existing source-agnostic `backupStore`/
  `storageTarget` — no new per-type branching should be needed there either.
