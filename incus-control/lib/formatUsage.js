// Human-readable formatting for instance memory/CPU, used when handing
// projectInstance() output to Jarvis — the raw byte count and cumulative
// nanosecond counter it carries (for the UI's own fmtBytes()/delta-based
// percent calc) are meaningless read as-is by an LLM or a human in chat.
export function formatBytes(n) {
  n = Number(n) || 0;
  if (n <= 0) return '0 B';
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  let i = 0; let v = n;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${v.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
}

// inst.state.cpu.usage is cumulative CPU time in nanoseconds consumed since
// the instance started — NOT an instantaneous load. A live percentage needs
// two samples over a known interval (see public/app.js's recordCpuSample),
// which a single server-side tool-call snapshot doesn't have. Report it as
// a duration instead, so it's not mistaken for a percentage.
export function formatCpuTime(ns) {
  ns = Number(ns) || 0;
  if (ns <= 0) return '0s of CPU time';
  const totalSeconds = Math.floor(ns / 1e9);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const parts = [];
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (!hours && !minutes) parts.push(`${seconds}s`);
  return `${parts.join(' ')} of CPU time (cumulative since start)`;
}
