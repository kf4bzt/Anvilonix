// Auto keeps an available guest shell, then uses the native serial console if
// exec cannot start (for example, a VM with no running Incus agent).
export function createConsoleSession({ request, name, mode = 'shell' }) {
  let activeMode = mode === 'serial' ? 'serial' : 'shell';
  const serial = {
    startPath: `/1.0/instances/${encodeURIComponent(name)}/console`,
    startBody: { width: 80, height: 24, type: 'console' },
  };
  return {
    ...(mode === 'serial' ? serial : {}),
    get mode() { return activeMode; },
    get fallback() { return mode === 'auto' && activeMode === 'serial'; },
    request: async options => {
      try {
        const response = await request(options);
        if (mode !== 'auto' || (response.statusCode < 400 && response.json?.type !== 'error')) return response;
      } catch (error) {
        if (mode !== 'auto') throw error;
      }
      activeMode = 'serial';
      return request({ method: 'POST', path: serial.startPath, body: serial.startBody });
    },
  };
}
