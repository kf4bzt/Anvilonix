import { captureCommand } from './capture.js';

export function isVaultEncrypted(text) {
  return typeof text === 'string' && text.startsWith('$ANSIBLE_VAULT');
}

export async function vaultView(filePath, { vaultPasswordFile, spawn } = {}) {
  if (!vaultPasswordFile) throw new Error('no vault password file configured');
  const { code, stdout, stderr } = await captureCommand(
    'ansible-vault', ['view', '--vault-password-file', vaultPasswordFile, filePath], { spawn });
  if (code !== 0) throw new Error(stderr.trim() || 'vault view failed');
  return stdout;
}

export async function vaultEncryptFile(filePath, { vaultPasswordFile, spawn } = {}) {
  if (!vaultPasswordFile) throw new Error('no vault password file configured');
  const { code, stderr } = await captureCommand(
    'ansible-vault', ['encrypt', '--vault-password-file', vaultPasswordFile, filePath], { spawn });
  if (code !== 0) throw new Error(stderr.trim() || 'vault encrypt failed');
}
