import {Router} from 'express';
const APPS = {deploy: 'Deploy', backups: 'Backups'}, ROLES = ['viewer', 'operator', 'admin'];
const key = u => String(u).toLowerCase();

// Usernames must match exactly (case-insensitively) across apps for workspace sign-in
// to work, and each app applies its own local role. This reports gaps; it changes nothing.
export function compareIdentity(control, apps) {
  const rows = control.map(u => ({username: u.username, role: u.role, apps: Object.fromEntries(Object.entries(apps).map(([id, a]) => {
    if (a.status !== 'ok') return [id, {state: 'unknown'}];
    const m = a.users.find(x => key(x.username) === key(u.username));
    return [id, m ? {state: m.role === u.role ? 'match' : 'role-differs', role: m.role} : {state: 'missing'}];
  }))}));
  const known = new Set(control.map(u => key(u.username)));
  return {rows, apps: Object.fromEntries(Object.entries(apps).map(([id, a]) => [id, {name: APPS[id], status: a.status, message: a.message, extraUsers: a.status === 'ok' ? a.users.filter(x => !known.has(key(x.username))).map(x => ({username: x.username, role: x.role})) : [], truncated: !!a.truncated}]))};
}

export function createIdentityRouter({appUsers,appProvision,appAccount}) {
  const router = Router();
  router.get('/', async (req, res, next) => {
    try {
      const control = await req.dashboard.control.request('/api/users');
      if (!Array.isArray(control) || control.length > 1000) return res.status(503).json({error: 'Control user list unavailable'});
      const apps = {};
      for (const id of Object.keys(APPS)) {
        try {
          const r = await appUsers(req.dashboard, id);
          apps[id] = r === null ? {status: 'not-configured'} : {status: 'ok', users: Array.isArray(r.users) ? r.users : [], truncated: r.truncated === true};
        } catch (e) {
          apps[id] = e.status === 403 ? {status: 'forbidden', message: 'Your account has no local administrator role in this app'} : {status: 'unavailable', message: 'The app did not answer. Update it to the latest release.'};
        }
      }
      res.json({checkedAt: new Date().toISOString(), ...compareIdentity(control.map(u => ({username: String(u.username), role: String(u.role)})), apps)});
    } catch (e) { next(e); }
  });
  // Creates a missing account (single-sign-on only) or aligns the role in Deploy and/or Backups.
  // The role is always Control's; the browser never supplies it.
  router.post('/provision', async (req, res, next) => {
    try {
      const {username, apps, confirmName} = req.body || {};
      if (typeof username !== 'string' || !username || username.length > 64) return res.status(400).json({error: 'Choose a Control user'});
      if (confirmName !== username) return res.status(400).json({error: 'Type the exact username to confirm'});
      if (!Array.isArray(apps) || !apps.length || apps.length > 2 || new Set(apps).size !== apps.length || apps.some(a => !Object.hasOwn(APPS, a))) return res.status(400).json({error: 'Choose Deploy, Backups or both'});
      const users = await req.dashboard.control.request('/api/users'), user = Array.isArray(users) ? users.find(u => u.username === username) : null;
      if (!user) return res.status(404).json({error: 'That user does not exist in Control'});
      if (!ROLES.includes(user.role)) return res.status(409).json({error: 'That Control role cannot be provisioned'});
      const results = {};
      for (const id of apps) {
        try { const r = await appProvision(req.dashboard, id, {username, role: user.role}); results[id] = r === null ? {status: 'not-configured'} : {status: 'ok', result: String(r.result)}; }
        catch (e) { results[id] = {status: 'failed', message: typeof e.upstreamMessage === 'string' && e.upstreamMessage.length <= 200 ? e.upstreamMessage : 'The app did not answer. Update it to the latest release.'}; }
      }
      res.json({username, role: user.role, results});
    } catch (e) { next(e); }
  });
  // Password reset or deletion of an existing account inside Deploy or Backups. Never touches Control.
  router.post('/account', async (req, res, next) => {
    try {
      const {app, username, action, password, confirmName} = req.body || {};
      if (!Object.hasOwn(APPS, app)) return res.status(400).json({error: 'Choose Deploy or Backups'});
      if (typeof username !== 'string' || !username || username.length > 64) return res.status(400).json({error: 'Choose an account'});
      if (!['set-password', 'delete'].includes(action)) return res.status(400).json({error: 'Choose reset password or delete'});
      if (confirmName !== username) return res.status(400).json({error: 'Type the exact username to confirm'});
      if (action === 'set-password' && (typeof password !== 'string' || password.length < 12 || password.length > 128 || /[\0\r\n]/.test(password))) return res.status(400).json({error: 'Password must be 12 to 128 characters with no line breaks'});
      let result;
      try { result = await appAccount(req.dashboard, app, action, {username, ...(action === 'set-password' ? {password} : {})}); }
      catch (e) { return res.status([400, 404, 409].includes(e.status) ? e.status : 502).json({error: typeof e.upstreamMessage === 'string' && e.upstreamMessage.length <= 200 && [400, 404, 409].includes(e.status) ? e.upstreamMessage : e.status === 403 ? 'Your account has no local administrator role in this app' : 'The app did not answer. Update it to the latest release.'}); }
      if (result === null) return res.status(409).json({error: 'Workspace sign-in is not configured for this app'});
      res.json({app, username, result: String(result.result)});
    } catch (e) { next(e); }
  });
  return router;
}
