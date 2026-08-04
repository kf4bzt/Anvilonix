const CONTAINER_FTYPES = new Set(['squashfs', 'root.tar.xz']);
const VM_FTYPES = new Set(['disk-kvm.img', 'disk1.img', 'disk.qcow2']);

// Pure: map a simplestreams images.json to a trimmed, arch-filtered list.
export function parseRemoteImages(imagesJson, { arch } = {}) {
  const products = (imagesJson && imagesJson.products) || {};
  const out = [];
  for (const key of Object.keys(products)) {
    const p = products[key] || {};
    if (arch && p.arch !== arch) continue;
    const versions = p.versions || {};
    const vkeys = Object.keys(versions);
    if (!vkeys.length) continue;
    const latest = versions[vkeys.sort().at(-1)] || {};
    const items = latest.items || {};
    let container = false;
    let vm = false;
    for (const it of Object.values(items)) {
      if (CONTAINER_FTYPES.has(it && it.ftype)) container = true;
      if (VM_FTYPES.has(it && it.ftype)) vm = true;
    }
    if (!container && !vm) continue;
    const alias = String(p.aliases || '').split(',')[0].trim();
    if (!alias) continue;
    const latestSerial = vkeys.sort().at(-1) || '';
    out.push({ alias, os: p.os || '', release: p.release_title || p.release || '', releaseRaw: p.release || '', serial: latestSerial, variant: p.variant || '', container, vm });
  }
  out.sort((a, b) => a.alias.localeCompare(b.alias));
  return out;
}

// Fetch + cache the raw catalog per image server; parse (arch-filter) per call.
export function createRemoteImages({ fetchFn = fetch, ttlMs = 10 * 60 * 1000 } = {}) {
  const cache = new Map(); // imageServer -> { at, data }
  return async function fetchRemoteImages({ imageServer, arch }) {
    const now = Date.now();
    const hit = cache.get(imageServer);
    let imagesJson;
    if (hit && now - hit.at < ttlMs) {
      imagesJson = hit.data;
    } else {
      const res = await fetchFn(`${imageServer}/streams/v1/images.json`);
      if (!res.ok) {
        const e = new Error(`image catalog fetch failed (${res.status})`);
        e.statusCode = 502; e.expose = true;
        throw e;
      }
      imagesJson = await res.json();
      cache.set(imageServer, { at: now, data: imagesJson });
    }
    return parseRemoteImages(imagesJson, { arch });
  };
}
