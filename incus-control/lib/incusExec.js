export function buildExecRequest({ command, width = 80, height = 24 }) {
  return {
    command,
    'wait-for-websocket': true,
    interactive: true,
    environment: { TERM: 'xterm-256color' },
    width,
    height,
  };
}
