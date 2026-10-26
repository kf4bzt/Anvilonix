// Projection of Control's update tracker (`GET /api/updates`): latest Incus release, each
// server's daemon versions, image freshness and guest package checks. Only known fields of
// the expected types pass; absent data stays absent ("not checked"), never "up to date".
const NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const text = v => typeof v === 'string' ? v.slice(0, 128) : null;
const bool = v => typeof v === 'boolean' ? v : null;
const count = v => Number.isInteger(v) && v >= 0 ? v : null;
const entries = (o, max = 1000) => o && typeof o === 'object' && !Array.isArray(o) ? Object.entries(o).filter(([k]) => NAME.test(k)).slice(0, max) : [];

export function updatesView(raw) {
  const latest = raw?.latestIncusVersion && typeof raw.latestIncusVersion === 'object' ? {version: text(raw.latestIncusVersion.version), checkedAt: text(raw.latestIncusVersion.checkedAt)} : null;
  const daemon = Object.fromEntries(entries(raw?.daemon).map(([id, d]) => [id, {checkedAt: text(d?.checkedAt), version: text(d?.version), outdated: bool(d?.outdated), mismatched: bool(d?.mismatched), members: entries(d?.members).map(([name, v]) => ({name, version: text(v)}))}]));
  const images = Object.fromEntries(entries(raw?.images).map(([id, byInstance]) => [id, Object.fromEntries(entries(byInstance).map(([name, i]) => [name, {checkedAt: text(i?.checkedAt), outdated: bool(i?.outdated), currentSerial: text(i?.currentSerial), latestSerial: text(i?.latestSerial)}]))]));
  const guests = Object.fromEntries(entries(raw?.guestUpdates).map(([id, byInstance]) => [id, Object.fromEntries(entries(byInstance).map(([name, g]) => [name, guestEntry(g)]))]));
  return {latest, daemon, images, guests};
}
export const guestEntry = g => ({checkedAt: text(g?.checkedAt), pending: count(g?.pending), available: bool(g?.available), os: text(g?.os)});
