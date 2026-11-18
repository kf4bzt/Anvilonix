import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';

// A fake child process. `script(child, cmd, args, opts)` drives it: write to child.stdout and
// call child.exit(code) when done.
export function fakeSpawn(script) {
  const calls = [];
  const fn = (cmd, args, opts) => {
    const child = new EventEmitter();
    child.stdout = new PassThrough();
    child.stderr = new PassThrough();
    child.killed = null;
    child.kill = (signal) => { child.killed = signal; setImmediate(() => child.emit('close', null, signal)); };
    child.exit = (code) => setImmediate(() => { child.stdout.end(); child.stderr.end(); setImmediate(() => child.emit('close', code, null)); });
    calls.push({ cmd, args, opts });
    setImmediate(() => script(child, cmd, args, opts));
    return child;
  };
  return { fn, calls };
}

// A fake `ansible-playbook scan.yml`: reads the generated inventory and writes each host's
// result file, or a fatal line, as the real playbook and Ansible would.
export function fakeAnsible(perAlias) {
  return fakeSpawn(async (child, _cmd, args) => {
    const inventory = await readFile(args[args.indexOf('-i') + 1], 'utf8');
    const outDir = JSON.parse(args[args.indexOf('-e') + 1]).anvilonix_output_dir;
    let failed = false;
    for (const line of inventory.split('\n').filter((l) => /^h\d+ /.test(l))) {
      const alias = line.split(' ')[0];
      const address = line.match(/ansible_host=(\S+)/)[1];
      const outcome = perAlias(address);
      if (outcome.fatal) { failed = true; child.stdout.write(`fatal: [${alias}]: ${outcome.fatal}\n`); continue; }
      await writeFile(join(outDir, `${alias}.json`), JSON.stringify(outcome));
      child.stdout.write(`ok: [${alias}]\n`);
    }
    child.exit(failed ? 2 : 0);
  });
}

export const rawScan = ({ serverName = 'incus1', pending = 3, security = 1, reboot = false } = {}) => ({
  simulate: [
    ...Array.from({ length: security }, (_, i) => `Inst libsec${i} [1.0] (1.1 Debian-Security:12/stable-security [amd64])`),
    ...Array.from({ length: pending - security }, (_, i) => `Inst pkg${i} [1.0] (1.1 Debian:12.8/stable [amd64])`),
    'Conf pkg0 (1.1 Debian:12.8/stable [amd64])',
  ].join('\n'),
  policy: 'incus:\n  Installed: 1:6.18-debian12-202611\n  Candidate: 1:6.19-debian12-202611\n  Version table:\n     1:6.19-debian12-202611 500\n        500 https://pkgs.zabbly.com/incus/stable bookworm/main amd64 Packages\n',
  rebootRequired: reboot ? 'True' : 'False',
  kernel: '6.1.0-28-amd64\n',
  uptime: '86400.52 170000.00\n',
  incus: JSON.stringify({ environment: { server_name: serverName, server_version: '6.18', server_clustered: true } }),
});
