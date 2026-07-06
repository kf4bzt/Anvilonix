import { spawn as realSpawn } from 'node:child_process';

export function captureCommand(cmd, args, { spawn = realSpawn, input = null } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try { child = spawn(cmd, args); } catch (err) { reject(err); return; }
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (d) => { stdout += d.toString(); });
    child.stderr?.on('data', (d) => { stderr += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stdout, stderr }));
    if (input != null && child.stdin) { child.stdin.write(input); child.stdin.end(); }
  });
}
