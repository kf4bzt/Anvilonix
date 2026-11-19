// Golden images: publish an instance's current disk as a local Incus image.
// The source is only snapshotted. With preparation, the snapshot is copied into a
// temporary instance with no network, the per-machine identity is cleared there, and that
// copy is published. The snapshot and temporary instance are always removed afterwards.
import { randomBytes } from 'node:crypto';
import { instanceToTemplateSpec } from './instanceToTemplateSpec.js';

export const ALIAS_RE = /^[a-z0-9][a-z0-9._-]{0,62}$/;
const fail = (message, statusCode = 400) => { throw Object.assign(new Error(message), { statusCode, expose: true }); };

// Runs inside the temporary copy. Each change prints one line for the job report.
export const PREPARE_SCRIPT = `set -u
if [ -f /etc/machine-id ]; then : > /etc/machine-id && echo "Cleared the machine ID; each copy creates its own on first boot."; fi
if [ -f /var/lib/dbus/machine-id ] && [ ! -L /var/lib/dbus/machine-id ]; then rm -f /var/lib/dbus/machine-id && echo "Removed the separate D-Bus machine ID."; fi
if ls /etc/ssh/ssh_host_*_key >/dev/null 2>&1; then
  rm -f /etc/ssh/ssh_host_* && echo "Removed the SSH host keys."
  if command -v ssh-keygen >/dev/null 2>&1 && [ -d /etc/systemd/system ]; then
    cat > /etc/systemd/system/anvilonix-ssh-hostkeys.service <<'UNIT'
[Unit]
Description=Create SSH host keys for this copy (Anvilonix)
ConditionPathExists=!/etc/ssh/ssh_host_ed25519_key
Before=ssh.service sshd.service

[Service]
Type=oneshot
ExecStart=/usr/bin/ssh-keygen -A

[Install]
WantedBy=multi-user.target
UNIT
    mkdir -p /etc/systemd/system/multi-user.target.wants
    ln -sf ../anvilonix-ssh-hostkeys.service /etc/systemd/system/multi-user.target.wants/anvilonix-ssh-hostkeys.service
    echo "Each copy creates its own SSH host keys on first boot."
  else
    echo "WARNING: no systemd or ssh-keygen found. Run ssh-keygen -A on each copy before using SSH."
  fi
fi
if command -v cloud-init >/dev/null 2>&1; then cloud-init clean --logs >/dev/null 2>&1 && echo "Reset cloud-init so it runs again on each copy."; fi
sync
echo ANVILONIX-PREPARED
`;

const integer = (v) => (/^[1-9]\d{0,2}$/.test(String(v || '')) ? Number(v) : undefined);
const size = (v) => (/^[1-9]\d*(?:MiB|GiB|TiB|MB|GB|TB)$/.test(String(v || '')) ? String(v) : undefined);

// The settings a template built from this image would use.
export function templateSettings(inst) {
  const s = instanceToTemplateSpec(inst);
  const out = { type: s.type === 'virtual-machine' ? 'virtual-machine' : 'container', profiles: s.profiles.length ? s.profiles : ['default'] };
  if (integer(s.cpu)) out.cpu = integer(s.cpu);
  if (size(s.memory)) out.memory = size(s.memory);
  if (s.network) out.network = s.network;
  const port = (v) => (/^\d{1,5}$/.test(String(v)) && Number(v) >= 1 && Number(v) <= 65535 ? Number(v) : null);
  const ports = s.ports.map(({ host, container, protocol }) => ({ host: port(host), container: port(container), ...(protocol === 'udp' ? { protocol } : {}) })).filter((p) => p.host && p.container);
  if (out.type === 'container' && ports.length) out.ports = ports;
  return out;
}

// The temporary copy keeps only its root disk (and Incus's own agent and cloud-init
// drives). Everything else is removed: NICs could clash with the source on the network,
// proxy devices would try to bind host ports the source already holds, and extra disks,
// GPUs, USB or PCI devices may be in use by the source or not shareable. An image is built
// from the root disk only, so none of them is needed.
export function keepOnCopy(d) {
  if (d?.type !== 'disk') return false;
  return d.path === '/' || /^(agent|cloud-init):/.test(String(d.source || ''));
}

const isWindows = (inst) => String(inst?.config?.['image.os'] || '').toLowerCase().includes('windows');
const rootSize = (inst) => inst?.expanded_devices?.root?.size || null;

export async function publishPreview(client, name, alias) {
  if (typeof alias !== 'string' || !ALIAS_RE.test(alias)) fail('Image name: lowercase letters, numbers, dots, dashes or underscores, starting with a letter or number (up to 63).');
  const inst = await client.getInstance(name);
  const taken = await client.getImageAlias(alias).then(() => true, (e) => { if (e.statusCode === 404) return false; throw e; });
  return {
    instance: { name: inst.name, uuid: inst.config?.['volatile.uuid'] || null, type: inst.type, status: inst.status, location: inst.location || null, os: inst.config?.['image.os'] || null, release: inst.config?.['image.release'] || null },
    alias, aliasTaken: taken, rootSize: rootSize(inst), windows: isWindows(inst),
    settings: templateSettings(inst),
  };
}

const stamp = (now) => new Date(now).toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');

async function waitForExec(client, name, { timeoutMs, sleep, now }) {
  const until = now() + timeoutMs;
  for (;;) {
    try { const r = await client.execNonInteractive(name, ['/bin/sh', '-c', 'echo ready']); if (r?.returnCode === 0) return; } catch { /* agent not up yet */ }
    if (now() >= until) fail('The temporary copy did not become ready for commands. For a VM, check that the Incus agent runs in the guest, or publish without preparation.', 502);
    await sleep(5000);
  }
}

export async function publishImage(client, name, { alias, description = '', prepare = true, uuid, user }, {
  now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), execTimeoutMs = 180000, id = () => randomBytes(3).toString('hex'),
} = {}) {
  if (typeof alias !== 'string' || !ALIAS_RE.test(alias)) fail('Invalid image name');
  if (typeof description !== 'string' || description.length > 500) fail('Description: up to 500 characters');
  const inst = await client.getInstance(name);
  if (!uuid || inst.config?.['volatile.uuid'] !== uuid) fail('The instance changed since the review (it was replaced or renamed). Review again.', 409);
  if (prepare && isWindows(inst)) fail('Preparation supports Linux guests only. Publish without preparation.');
  const taken = await client.getImageAlias(alias).then(() => true, (e) => { if (e.statusCode === 404) return false; throw e; });
  if (taken) fail(`An image named ${alias} already exists. Choose another name.`, 409);

  const snap = `anvilonix-publish-${stamp(now())}`;
  const temp = `anvilonix-publish-${id()}`;
  const report = [], leftovers = [];
  let tempCreated = false, snapCreated = false, result, error;
  try {
    await client.createSnapshot(name, snap);
    snapCreated = true;
    report.push(`Took snapshot ${snap} of ${name}.`);
    let source = { type: 'snapshot', name: `${name}/${snap}` };
    if (prepare) {
      const devices = {};
      for (const [key, d] of Object.entries(inst.expanded_devices || {})) if (!keepOnCopy(d)) devices[key] = { type: 'none' };
      await client.createInstance({ name: temp, type: inst.type, source: { type: 'copy', source: `${name}/${snap}`, instance_only: true }, devices, config: { 'boot.autostart': 'false' } }, inst.location && inst.location !== 'none' ? inst.location : undefined);
      tempCreated = true;
      report.push(`Copied it to ${temp} with only its root disk attached (no network, port forwards or other devices).`);
      await client.instanceAction(temp, 'start');
      await waitForExec(client, temp, { timeoutMs: execTimeoutMs, sleep, now });
      const out = await client.execNonInteractive(temp, ['/bin/sh', '-c', PREPARE_SCRIPT]);
      const lines = String(out?.stdout || '').split('\n').map((l) => l.trim()).filter(Boolean);
      if (out?.returnCode !== 0 || !lines.includes('ANVILONIX-PREPARED')) fail('Preparing the copy failed. Nothing was published; the source was not changed.', 502);
      report.push(...lines.filter((l) => l !== 'ANVILONIX-PREPARED'));
      await client.instanceAction(temp, 'stop', { timeout: 60, force: false }).catch(() => client.instanceAction(temp, 'stop', { force: true }));
      source = { type: 'instance', name: temp };
    }
    const op = await client.publishImage({
      source, public: false,
      aliases: [{ name: alias, description }],
      properties: {
        description: description || `Published from ${name}`,
        ...(inst.config?.['image.os'] ? { os: inst.config['image.os'] } : {}),
        ...(inst.config?.['image.release'] ? { release: inst.config['image.release'] } : {}),
        'anvilonix.source': name, 'anvilonix.source-uuid': uuid,
        'anvilonix.published-by': String(user || ''), 'anvilonix.prepared': String(!!prepare),
      },
    });
    const fingerprint = op?.metadata?.fingerprint || null;
    report.push(`Published image ${alias}${fingerprint ? ` (${fingerprint.slice(0, 12)})` : ''}.`);
    result = { alias, fingerprint, prepared: !!prepare, type: inst.type, settings: templateSettings(inst), report };
  } catch (e) {
    error = e;
  } finally {
    if (tempCreated) {
      await client.instanceAction(temp, 'stop', { force: true }).catch(() => {});
      await client.deleteInstance(temp).then(() => report.push(`Deleted ${temp}.`), () => leftovers.push(`temporary instance ${temp}`));
    }
    if (snapCreated) await client.deleteSnapshot(name, snap).then(() => report.push(`Deleted snapshot ${snap}.`), () => leftovers.push(`snapshot ${name}/${snap}`));
  }
  if (error) {
    if (leftovers.length) error.message = `${error.message} Remove by hand: ${leftovers.join(', ')}.`;
    throw error;
  }
  return { ...result, leftovers };
}
