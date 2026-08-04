// Pure command-building and output-parsing for the guest-package-update probe.
// No I/O — lib/updateScanner.js is responsible for actually running these commands
// via client.execNonInteractive and passing the resulting stdout back through
// packageManagerFromDetectOutput / parseUpdateCount.

export function detectPackageManagerCommand() {
  return ['sh', '-c', 'command -v apt-get || command -v dnf || command -v apk || echo NONE'];
}

export function packageManagerFromDetectOutput(stdout) {
  const line = String(stdout || '').trim().split('\n')[0] || '';
  if (!line || line === 'NONE') return null;
  if (line.endsWith('apt-get')) return 'apt';
  if (line.endsWith('dnf')) return 'dnf';
  if (line.endsWith('apk')) return 'apk';
  return null;
}

export function updateCountCommand(pm) {
  if (pm === 'apt') return ['sh', '-c', 'apt-get update >/dev/null 2>&1; apt-get -s upgrade 2>/dev/null | grep -c "^Inst "'];
  if (pm === 'apk') return ['sh', '-c', 'apk update >/dev/null 2>&1; apk list -u 2>/dev/null | wc -l'];
  // NOT live-verified against a real dnf/Fedora/RHEL-family container (none exist in this
  // cluster) — standard-convention command, confirm on first real use against a dnf host.
  if (pm === 'dnf') return ['sh', '-c', 'dnf check-update -q 2>/dev/null | grep -vE "^$|^Last metadata" | wc -l'];
  return null;
}

export function parseUpdateCount(stdout) {
  const trimmed = String(stdout || '').trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const n = parseInt(trimmed, 10);
  return Number.isFinite(n) ? n : null;
}
