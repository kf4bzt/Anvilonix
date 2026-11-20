// Control user management through the administrator's own Control session. Control keeps
// the accounts, hashes passwords and refuses to demote or delete the last administrator;
// Dashboard adds the checks Control lacks (password length, no self role change).
const bad = (message, statusCode = 400) => Object.assign(new Error(message), {statusCode, expose: true});
export const ROLES = ['viewer', 'operator', 'admin'];
const USERNAME = /^[A-Za-z0-9._-]{1,64}$/, ID = /^[A-Za-z0-9_-]{1,64}$/;
export const validUserId = id => ID.test(id);

export function passwordOk(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 128 || /[\0\r\n]/.test(password)) throw bad('Password must be 12 to 128 characters with no line breaks');
  return password;
}
export const userView = u => ({id: String(u.id), username: String(u.username), role: String(u.role), createdAt: u.createdAt ? String(u.createdAt) : null, twoFactor: u.twoFactor === true});

export function newUser(body) {
  if (typeof body?.username !== 'string' || !USERNAME.test(body.username)) throw bad('Username: 1–64 letters, digits, dot, dash or underscore');
  if (!ROLES.includes(body.role)) throw bad('Choose viewer, operator or admin');
  return {username: body.username, password: passwordOk(body.password), role: body.role};
}

// Returns the body for Control's update. Role and password changes need the exact username.
export function userChange(body, target, actingUsername) {
  const patch = {};
  if (body?.confirmName !== target.username) throw bad('Type the exact username to confirm');
  if (body.role !== undefined) {
    if (!ROLES.includes(body.role)) throw bad('Choose viewer, operator or admin');
    if (target.username === actingUsername && body.role !== target.role) throw bad('You cannot change your own role; ask another administrator');
    if (body.role !== target.role) patch.role = body.role;
  }
  if (body.password !== undefined) patch.password = passwordOk(body.password);
  if (!Object.keys(patch).length) throw bad('Nothing changed');
  return patch;
}
