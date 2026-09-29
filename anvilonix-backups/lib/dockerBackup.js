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
// can be large, same discipline performBackup.js established for Incus
// exports). Only named-volume mounts (Type: "volume") are backed up — bind
// mounts reference host paths outside any container's control.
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
    // storageTarget.upload() can reject before the entry-writing loop below
    // ever awaits it (e.g. a target that fails fast without consuming the
    // stream) — mark it handled now so Node doesn't flag an unhandled
    // rejection in that gap; the real error still surfaces normally at the
    // `await uploadPromise` a few lines down.
    uploadPromise.catch(() => {});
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
    return { name: backupName, bytes, localLocation: storageTarget.location?.(remoteKey(source.id, instance, backupName)) };
  } finally {
    for (const f of staged) await unlink(f.path).catch(() => {});
  }
}
