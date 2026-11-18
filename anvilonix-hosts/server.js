// Anvilonix Hosts: a headless runner that holds a dedicated SSH key and runs fixed,
// checked-in Ansible playbooks against Incus hosts for the Anvilonix Dashboard.
import { join } from 'node:path';
import { createApp } from './app.js';
import { ensureKeyPair, validSourceAddress } from './lib/sshKeys.js';
import { createInventory } from './lib/inventory.js';
import { createRuns } from './lib/runs.js';
import { createScanner } from './lib/scan.js';
import { createOsUpdater } from './lib/osUpdate.js';

const env = process.env;
const dataDir = env.DATA_DIR || '/app/data';
const port = Number(env.PORT || 8086);
const scanHours = Number(env.SCAN_INTERVAL_HOURS || 6);
const sourceAddress = env.HOSTS_SOURCE_ADDRESS || null;
// The Incus instance this service runs in, if any. A rolling update skips that instance's
// member, so the update never stops the runner partway.
const runnerInstance = env.HOSTS_INSTANCE || null;
if (runnerInstance && !/^[A-Za-z0-9][A-Za-z0-9-]{0,62}$/.test(runnerInstance)) throw new Error('HOSTS_INSTANCE must be an Incus instance name');
if (sourceAddress && !validSourceAddress(sourceAddress)) throw new Error('HOSTS_SOURCE_ADDRESS must be an address or a CIDR range');
if (!Number.isFinite(scanHours) || scanHours < 0) throw new Error('SCAN_INTERVAL_HOURS must be 0 (off) or more');

const key = await ensureKeyPair(join(dataDir, 'ssh'));
const inventory = createInventory(join(dataDir, 'inventory.json'));
const runs = createRuns({ dir: join(dataDir, 'runs') });
await runs.recover();
const scanner = createScanner({ inventory, runs, key, dataDir });
const updater = createOsUpdater({ inventory, runs, scanner, key, dataDir });
const app = createApp({ token: env.HOSTS_TOKEN, key, inventory, scanner, runs, updater, sourceAddress, runnerInstance });

app.listen(port, env.HOST || '0.0.0.0', () => {
  console.log(`anvilonix-hosts listening on ${port}; runner key ${key.fingerprint}`);
});

// Scheduled scans of every mapped host. Skipped while another run is active.
async function scheduledScan() {
  if (runs.busy() || !(await inventory.list()).length) return;
  try {
    const { run } = await scanner.scan({ user: 'schedule' });
    console.log(`scheduled scan ${run.id}: ${run.status}`);
  } catch (err) {
    console.error(`scheduled scan failed: ${err.message}`);
  }
}
if (scanHours > 0) {
  setTimeout(scheduledScan, 2 * 60 * 1000).unref();
  setInterval(scheduledScan, scanHours * 3600 * 1000).unref();
}
