import {Router} from 'express';
const APPS = {deploy: 'Deploy', backups: 'Backups'};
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

export function createIdentityRouter({appUsers}) {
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
  return router;
}
