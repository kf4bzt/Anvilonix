// Shared image-build helper. Reads public assets/package metadata only.
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
function writeBuildInfo({ root = process.cwd(), revision = null, builtAt = new Date().toISOString() } = {}) {
  if (revision === 'unknown' || revision === '') revision = null;
  if (revision !== null && !/^[a-f0-9]{40}$/.test(revision)) throw new Error('Expected a full Git commit SHA');
  if (!Number.isFinite(Date.parse(builtAt))) throw new Error('Invalid build timestamp');
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  if (typeof pkg.name !== 'string' || !/^[a-z0-9-]+$/.test(pkg.name) || typeof pkg.version !== 'string' || !/^[0-9A-Za-z.+-]{1,64}$/.test(pkg.version)) throw new Error('Invalid public package metadata');
  const palette = fs.readFileSync(path.join(root, 'public/anvilonix-palette.css'));
  const data = { schemaVersion: 1, app: pkg.name, version: pkg.version, revision, builtAt: new Date(builtAt).toISOString(), paletteSha256: createHash('sha256').update(palette).digest('hex') };
  const output = path.join(root, 'public/build-info.json');
  fs.writeFileSync(output, JSON.stringify(data) + '\n', { mode: 0o644 });
  fs.chmodSync(output, 0o644);
  return data;
}
module.exports = { writeBuildInfo };
if (require.main === module) writeBuildInfo({ revision: process.argv[2] || null });
