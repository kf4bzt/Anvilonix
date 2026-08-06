// Interprets the Ceph mgr restful-module's plain-JSON responses over an
// injected transport. Unlike Incus, there's no sync/async envelope — a
// 2xx response body IS the result.
//
// The three endpoint paths below (/health, /osd, /pool) are the restful
// module's documented resource endpoints for cluster health, OSD status,
// and pool listing. This is best-effort: no live Ceph cluster exists yet
// to verify the exact paths/response shapes against, so this is the one
// place to correct if they turn out wrong once Ceph is actually deployed.
export function createCephClient({ request }) {
  async function call(path) {
    const { statusCode, json } = await request({ method: 'GET', path });
    if (statusCode >= 400) {
      const e = new Error((json && json.detail) || `ceph error ${statusCode}`);
      e.statusCode = statusCode;
      e.expose = true;
      throw e;
    }
    return json;
  }
  return {
    getHealth: () => call('/health'),
    getOsdStatus: () => call('/osd'),
    getPools: () => call('/pool'),
  };
}
