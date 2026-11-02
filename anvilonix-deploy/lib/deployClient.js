// Incus Control's authenticated session API. Keep both signed session cookies.
export function createDeployClient({ baseUrl, username, password }) {
  baseUrl = baseUrl.replace(/\/+$/, '');
  const cookies = new Map();
  let loggedIn = false;
  let loginPromise;
  async function fetchJson(path, opts = {}) {
    const res = await fetch(`${baseUrl}${path}`, {
      ...opts, redirect: 'error', signal: AbortSignal.timeout((opts.method === 'POST' && path.endsWith('/instances')) || (opts.method === 'DELETE' && /\/instances\/[^/]+$/.test(path)) ? 300000 : path.endsWith('/readiness') ? 45000 : 15000),
      headers: { 'Content-Type': 'application/json', ...(cookies.size ? { Cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') } : {}) },
    });
    for (const header of res.headers.getSetCookie()) {
      const pair = header.split(';')[0];
      const split = pair.indexOf('=');
      if (split > 0) cookies.set(pair.slice(0, split), pair.slice(split + 1));
    }
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); }
    catch { throw Object.assign(new Error(`Incus Control returned a non-JSON response (HTTP ${res.status})`), { statusCode: res.status }); }
    if (!res.ok) throw Object.assign(new Error(body.error || `HTTP ${res.status}`), { statusCode: res.status });
    return body;
  }
  async function login(user = username, pass = password) {
    if (!user || !pass) throw new Error('Incus Control username and password are not configured');
    const identity = await fetchJson('/login', { method: 'POST', body: JSON.stringify({ username: user, password: pass }) });
    if (!cookies.size) throw new Error('Incus Control login returned no session cookie');
    loggedIn = true;
    return identity;
  }
  async function ensureAuth() {
    if (loggedIn) return;
    if (!loginPromise) loginPromise = login().finally(() => { loginPromise = undefined; });
    await loginPromise;
  }
  async function request(path, opts) {
    await ensureAuth();
    try { return await fetchJson(path, opts); }
    catch (error) {
      if (error.statusCode !== 401) throw error;
      loggedIn = false;
      cookies.clear();
      await ensureAuth();
      // Only retry on an explicit authentication rejection, never a timeout.
      return fetchJson(path, opts);
    }
  }
  const serverPath = id => `/api/servers/${encodeURIComponent(id)}`;
  return {
    login,
    listServers: () => request('/api/servers'),
    listImages: id => request(`${serverPath(id)}/images`),
    listProfiles: id => request(`${serverPath(id)}/profiles`),
    listNetworks: id => request(`${serverPath(id)}/networks`),
    listInstances: id => request(`${serverPath(id)}/instances`),
    checkReadiness: (id, name, check) => request(`${serverPath(id)}/instances/${encodeURIComponent(name)}/readiness`, { method: 'POST', body: JSON.stringify({ check }) }),
    createInstance: (id, spec) => request(`${serverPath(id)}/instances`, { method: 'POST', body: JSON.stringify(spec) }),
    deleteInstance: (id, name) => request(`${serverPath(id)}/instances/${encodeURIComponent(name)}`, { method: 'DELETE' }),
    async health() { try { await request('/api/servers'); return true; } catch { return false; } },
    _baseUrl: baseUrl,
    _resetCookie() { cookies.clear(); loggedIn = false; },
  };
}
