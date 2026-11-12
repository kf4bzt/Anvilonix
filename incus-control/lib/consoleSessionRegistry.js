// Normal consoles may coexist. A temporary probe requires exclusive dashboard
// access, and prevents a new dashboard console from interrupting it.
export function createConsoleSessionRegistry() {
  const sessions = new Map();
  const keyFor = (serverId, name) => `${serverId}:${name}`;
  return {
    busy(serverId, name) { return sessions.has(keyFor(serverId, name)); },
    acquire(serverId, name, probe = false) {
      const key = keyFor(serverId, name);
      const current = sessions.get(key);
      if (current?.probe || (probe && current?.count)) return null;
      const state = current || { count: 0, probe: false };
      state.count++; state.probe ||= probe; sessions.set(key, state);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (--state.count === 0) sessions.delete(key);
      };
    },
  };
}

export function consoleProbeCommand(nonce) {
  if (!/^[a-f0-9]{32}$/.test(nonce)) throw new Error('invalid diagnostic nonce');
  return ['/bin/sh', '-c', `printf 'doctor-ready:${nonce}\\n'; for doctor_attempt in 1 2 3; do IFS= read -r doctor_input || exit 0; if [ "$doctor_input" = 'doctor-ping:${nonce}' ]; then printf 'doctor-pong:${nonce}:'; stty size; fi; done`];
}
