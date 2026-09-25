export function cloudInitPreset({ family, username, password, sshKey }) {
  if (!['debian', 'rhel'].includes(family)) throw Error('Choose an account template.');
  if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(username) || username === 'root') throw Error('Enter a non-root Linux username (lowercase letters, digits, underscore or hyphen).');
  if (!password && !sshKey) throw Error('Enter a console password or an SSH public key.');
  if (sshKey && !/^(ssh-ed25519|ssh-rsa|ecdsa-sha2-\S+)\s+[A-Za-z0-9+/=]+(?:\s.*)?$/.test(sshKey)) throw Error('Enter a single SSH public key, not a private key.');
  const quote = value => JSON.stringify(value);
  return ['#cloud-config', 'users:', '  - default', `  - name: ${username}`, `    groups: [${family === 'rhel' ? 'wheel' : 'sudo'}]`, '    shell: /bin/bash', `    sudo: [${password ? '"ALL=(ALL) ALL"' : '"ALL=(ALL) NOPASSWD:ALL"'}]`, `    lock_passwd: ${password ? 'false' : 'true'}`,
    ...(password ? [`    plain_text_passwd: ${quote(password)}`] : []),
    ...(sshKey ? ['    ssh_authorized_keys:', `      - ${quote(sshKey)}`] : []),
    'ssh_pwauth: false', 'chpasswd:', '  expire: false', ''].join('\n');
}
