import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { unlink } from 'node:fs/promises';
import { createWriteStream, createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { createGunzip } from 'node:zlib';
import tar from 'tar-stream';
import { remoteKey } from './remoteKey.js';

const VOLUME_ENTRY_RE = /^volumes\/(.+)\.tar$/;

// `createContainer`'s scoped subset — Docker's inspect payload also carries
// read-only/derived fields (State, NetworkSettings, Id, ...) that `create`
// doesn't accept and would reject or silently ignore.
// Exported so dockerSnapshot.js's restore path shares one definition of
// "what's recreatable" rather than drifting from this one.
export const CONFIG_KEYS = ['Image', 'Env', 'Cmd', 'Entrypoint', 'Labels', 'WorkingDir', 'ExposedPorts'];
export const HOST_CONFIG_KEYS = ['Binds', 'PortBindings', 'RestartPolicy'];

export function pick(obj, keys) {
  const out = {};
  for (const k of keys) if (obj && obj[k] !== undefined) out[k] = obj[k];
  return out;
}

// Restores a dockerBackup()-produced archive onto its Docker source. Mirrors
// restoreBackup.js's failure posture (stop is best-effort, remove is hard —
// a failed remove must never fall through to creating over a still-live
// container), extended with Docker-specific steps: recreate named volumes
// and inject their data via putArchive (Docker has no bulk-import primitive
// the way Incus does), and re-derive the container from a scoped Config/
// HostConfig subset rather than replaying the saved inspect verbatim.
export async function dockerRestore({ source, instance, backupName, client, storageTarget, tmpDir }) {
  const key = remoteKey(source.id, instance, backupName);
  const archiveStream = await storageTarget.download(key);
  const extract = tar.extract();
  archiveStream.pipe(createGunzip()).pipe(extract);

  let inspect;
  let imagePath;
  const volumePaths = {};
  const staged = [];

  try {
    for await (const entry of extract) {
      const volumeMatch = entry.header.name.match(VOLUME_ENTRY_RE);
      if (entry.header.name === 'inspect.json') {
        const chunks = [];
        for await (const c of entry) chunks.push(c);
        inspect = JSON.parse(Buffer.concat(chunks));
      } else if (volumeMatch) {
        const volPath = join(tmpDir, `${randomUUID()}.tar`);
        await pipeline(entry, createWriteStream(volPath));
        volumePaths[volumeMatch[1]] = volPath;
        staged.push(volPath);
      } else if (entry.header.name === 'image.tar') {
        imagePath = join(tmpDir, `${randomUUID()}.tar`);
        await pipeline(entry, createWriteStream(imagePath));
        staged.push(imagePath);
      } else {
        entry.resume();
      }
    }

    let exists = true;
    try { await client.inspectContainer(instance); }
    catch (e) { if (e.statusCode === 404) exists = false; else throw e; }

    if (exists) {
      await client.stopContainer(instance).catch(() => {});
      await client.removeContainer(instance);
    }

    if (imagePath) await client.loadImage(createReadStream(imagePath));

    const volumeMounts = (inspect.Mounts || []).filter((m) => m.Type === 'volume');
    for (const mount of volumeMounts) await client.createVolume(mount.Name);

    const body = {
      ...pick(inspect.Config, CONFIG_KEYS),
      HostConfig: pick(inspect.HostConfig, HOST_CONFIG_KEYS),
    };
    const { Id: newId } = await client.createContainer(instance, body);

    for (const mount of volumeMounts) {
      const volPath = volumePaths[mount.Name];
      if (volPath) await client.putArchive(newId, mount.Destination, createReadStream(volPath));
    }

    await client.startContainer(newId);
    return { name: backupName };
  } finally {
    for (const f of staged) await unlink(f).catch(() => {});
  }
}
