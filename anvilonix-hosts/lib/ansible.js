// Shared `ansible-playbook` invocation: a temporary work directory, an inventory of host
// aliases (h0, h1, ...), known_hosts rebuilt from the pinned keys, and strict SSH options.
// Used by every playbook run so they all connect the same way.
import { mkdtemp, writeFile, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { knownHostsLine } from './sshKeys.js';

export const PLAYBOOK_DIR = fileURLToPath(new URL('../playbooks/', import.meta.url));
export const SSH_USER = 'anvilonix-hosts';

// `allHosts` is the whole inventory (for known_hosts); `hosts` are the run's targets, in order.
export async function prepareRun({ allHosts, hosts, knownHostsPath, key, playbook, extraVars = {}, hostVars = () => ({}) }) {
  await mkdir(dirname(knownHostsPath), { recursive: true, mode: 0o700 });
  await writeFile(knownHostsPath, `${allHosts.map(knownHostsLine).join('\n')}\n`, { mode: 0o600 });

  const work = await mkdtemp(join(tmpdir(), 'anvilonix-run-'));
  const outDir = join(work, 'out');
  await mkdir(outDir);
  const aliases = hosts.map((host, i) => ({ alias: `h${i}`, host }));
  const lines = aliases.map(({ alias, host }) => {
    const vars = { ansible_host: host.address, ansible_port: host.port, ...hostVars(host) };
    return `${alias} ${Object.entries(vars).map(([k, v]) => `${k}=${v}`).join(' ')}`;
  });
  const inventoryPath = join(work, 'inventory.ini');
  await writeFile(inventoryPath, `[targets]\n${lines.join('\n')}\n`);

  const sshArgs = `-o UserKnownHostsFile=${knownHostsPath} -o GlobalKnownHostsFile=/dev/null -o StrictHostKeyChecking=yes -o IdentitiesOnly=yes -o BatchMode=yes`;
  return {
    work, outDir, aliases,
    cmd: 'ansible-playbook',
    args: ['-i', inventoryPath, '-u', SSH_USER, '--private-key', key.privateKeyPath, '-f', '10', '--ssh-common-args', sshArgs,
      '-e', JSON.stringify({ anvilonix_output_dir: outDir, ...extraVars }), join(PLAYBOOK_DIR, playbook)],
    env: { HOME: work, ANSIBLE_HOME: join(work, '.ansible'), ANSIBLE_LOCAL_TEMP: join(work, '.ansible', 'tmp'), ANSIBLE_HOST_KEY_CHECKING: 'True', ANSIBLE_RETRY_FILES_ENABLED: 'False', ANSIBLE_NOCOLOR: '1' },
    cleanup: () => rm(work, { recursive: true, force: true }),
  };
}
