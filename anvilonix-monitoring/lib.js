import { createHash, timingSafeEqual } from 'node:crypto';

export function equalSecret(a, b) {
  const hash = value => createHash('sha256').update(value).digest();
  return timingSafeEqual(hash(String(a)), hash(String(b)));
}

export async function fetchJson(url, token, fetcher = fetch) {
  const response = await fetcher(url, { headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(45000) });
  if (!response.ok) throw new Error(`Upstream returned HTTP ${response.status}`);
  const text = await response.text();
  if (text.length > 20 * 1024 * 1024) throw new Error('Snapshot exceeds size limit');
  return JSON.parse(text);
}

export function createSampler() {
  let previous = new Map(), lastTimestamp;
  return snapshot => {
    // A cached panel response is not a new CPU sample.
    if (snapshot.generatedAt === lastTimestamp) return null;
    const next = new Map();
    for (const w of snapshot.workloads) {
      const now = Date.parse(w.sampledAt || snapshot.generatedAt);
      const before = previous.get(w.id);
      w.cpuCoresUsed = null;
      if (w.status === 'Running' && Number.isFinite(w.cpuSeconds)) {
        if (before && before.nodeId === w.nodeId && now > before.now && now - before.now <= 120000 && w.cpuSeconds >= before.value) {
          w.cpuCoresUsed = (w.cpuSeconds - before.value) / ((now - before.now) / 1000);
        }
        next.set(w.id, {value:w.cpuSeconds,now,nodeId:w.nodeId});
      }
      w.cpuPercent = w.cpuCoresUsed != null && w.cpuAllocated > 0 ? w.cpuCoresUsed / w.cpuAllocated * 100 : null;
    }
    previous = next; lastTimestamp = snapshot.generatedAt;
    for (const node of snapshot.nodes) {
      const workloads = snapshot.workloads.filter(w => w.nodeId === node.id);
      node.workloadCount = workloads.length;
      node.cpuAllocated = workloads.reduce((s,w) => s + (w.cpuAllocated || 0),0);
      node.memoryAllocated = workloads.reduce((s,w) => s + (w.memoryAllocated || 0),0);
      node.sharedCpuWorkloads = workloads.filter(w => w.cpuAllocated == null).length;
      node.unlimitedMemoryWorkloads = workloads.filter(w => w.memoryAllocated == null).length;
    }
    return snapshot;
  };
}

export function createHostSampler() {
  const samples = new Map();
  return (id, current) => {
    const old = samples.get(id);
    samples.set(id,current);
    if (!old || current.bootId !== old.bootId || current.cpuTotal <= old.cpuTotal || current.cpuIdle < old.cpuIdle) return null;
    const total = current.cpuTotal - old.cpuTotal;
    const idle = current.cpuIdle - old.cpuIdle;
    return idle > total ? null : Math.max(0, Math.min(100, (1-idle/total)*100));
  };
}

export function validateSnapshot(data) {
  if (data?.schemaVersion !== 1 || !Number.isFinite(Date.parse(data.generatedAt)) || !['servers','nodes','storage','workloads'].every(k => Array.isArray(data[k]))) throw new Error('Incompatible panel snapshot');
  if (data.nodes.some(n => typeof n.id !== 'string') || data.workloads.some(w => typeof w.id !== 'string')) throw new Error('Invalid snapshot identity');
  return data;
}

export function validateUrl(value) {
  const url = new URL(value);
  if (!['http:','https:'].includes(url.protocol) || url.username || url.password || url.hash || url.search) throw new Error('Use an HTTP(S) URL without embedded credentials, query, or fragment');
  return url;
}
