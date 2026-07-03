export function playbookCommand({ playbookPath, inventoryPath = null, check = false, vaultPasswordFile = null }) {
  if (!playbookPath) throw new Error('playbookPath required');
  const args = [];
  if (inventoryPath) args.push('-i', inventoryPath);
  if (check) args.push('--check');
  if (vaultPasswordFile) args.push('--vault-password-file', vaultPasswordFile);
  args.push(playbookPath);
  return { cmd: 'ansible-playbook', args };
}

export function adhocCommand({ pattern, module = 'ping', args = '', inventoryPath = null, check = false, vaultPasswordFile = null }) {
  if (!pattern) throw new Error('pattern required');
  const a = [pattern, '-m', module];
  if (args) a.push('-a', args);
  if (inventoryPath) a.push('-i', inventoryPath);
  if (check) a.push('--check');
  if (vaultPasswordFile) a.push('--vault-password-file', vaultPasswordFile);
  return { cmd: 'ansible', args: a };
}
