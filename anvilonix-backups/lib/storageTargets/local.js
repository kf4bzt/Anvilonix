import { mkdir, unlink, readdir, access, stat } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createWriteStream, createReadStream } from 'node:fs';

function safeJoin(root, key) {
  const full = resolve(root, key);
  if (full !== root && !full.startsWith(`${root}/`)) {
    throw Object.assign(new Error('invalid key: escapes storage root'), { statusCode: 400, expose: true });
  }
  return full;
}

// Storage target over a mounted directory — the default, first-class target for
// Phase 1 (most homelab users have a NAS/large-disk mount before they have S3 or
// SFTP set up). Implements the same {upload, list, remove, test} interface Phase 3
// extends to S3/SFTP, plus `download` (this target's own retrieval path — remote
// targets in Phase 3 don't need one, since a browser download re-fetches from Incus).
export function localTarget({ root }) {
  return {
    location(key) { return safeJoin(root, key); },
    async upload(stream, key) {
      const dest = safeJoin(root, key);
      await mkdir(dirname(dest), { recursive: true });
      await pipeline(stream, createWriteStream(dest));
    },
    async download(key) {
      const src = safeJoin(root, key);
      return createReadStream(src);
    },
    async list(prefix = '') {
      const dir = safeJoin(root, prefix);
      let entries;
      try { entries = await readdir(dir); } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
      const files = await Promise.all(entries.map(async (name) => {
        const s = await stat(resolve(dir, name)).catch(() => null);
        return s && s.isFile() ? `${prefix}${name}` : null;
      }));
      return files.filter(Boolean);
    },
    async remove(key) {
      await unlink(safeJoin(root, key)).catch((err) => { if (err.code !== 'ENOENT') throw err; });
    },
    // Local-target-only, like `download` — Anvilonix is the source of truth for
    // what backups exist (the on-source copy is deleted right after export), so
    // listing a source's backups reads this metadata back from storage itself
    // rather than re-querying the source.
    async stat(key) {
      const s = await stat(safeJoin(root, key));
      return { size: s.size, mtime: s.mtime.toISOString() };
    },
    async test() {
      await mkdir(root, { recursive: true });
      await access(root, fsConstants.W_OK);
    },
    // Recursively walks the whole root, unlike `list(prefix)` which only ever
    // reads one directory level (fine for its own callers — a source/instance
    // dir never nests further). Used by the status API (Phase 6) to enumerate
    // every backup that exists, including on-demand ones with no schedule and
    // therefore no recorded run, and to total storage used.
    async listAll() {
      const out = [];
      async function walk(dir, prefix) {
        let entries;
        try { entries = await readdir(dir, { withFileTypes: true }); }
        catch (err) { if (err.code === 'ENOENT') return; throw err; }
        for (const entry of entries) {
          const key = `${prefix}${entry.name}`;
          const full = resolve(dir, entry.name);
          if (entry.isDirectory()) await walk(full, `${key}/`);
          else {
            const s = await stat(full);
            out.push({ key, size: s.size, mtime: s.mtime.toISOString() });
          }
        }
      }
      await walk(root, '');
      return out;
    },
  };
}
