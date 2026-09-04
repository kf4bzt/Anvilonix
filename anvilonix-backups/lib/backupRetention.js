// Pure retention selection. Returns the names to delete. No I/O.
const DAY = 86400000;

export function toPrune(backups = [], { keepLast = 0, keepDays = 0 } = {}, nowEpoch = Date.now()) {
  if (!keepLast && !keepDays) return []; // retention disabled
  const rows = backups.map((b) => ({ name: b.name, t: b.createdAt ? Date.parse(b.createdAt) : NaN }));
  // newest first; unknown createdAt sorts as newest so a still-creating backup is never pruned
  rows.sort((a, b) => (Number.isNaN(b.t) ? Infinity : b.t) - (Number.isNaN(a.t) ? Infinity : a.t));
  const cutoff = keepDays ? nowEpoch - keepDays * DAY : -Infinity;
  const del = [];
  rows.forEach((r, i) => {
    const keepByCount = keepLast ? i < keepLast : false;
    const keepByAge = keepDays ? (Number.isNaN(r.t) || r.t >= cutoff) : false;
    if (!keepByCount && !keepByAge) del.push(r.name);
  });
  return del;
}
