import { captureCommand } from './capture.js';

export async function lintPlaybook(playbookPath, { spawn } = {}) {
  const { code, stdout, stderr } = await captureCommand('ansible-lint', ['--nocolor', playbookPath], { spawn });
  return { ok: code === 0, output: `${stdout}${stderr}`.trim() };
}
