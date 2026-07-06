// Seed a single 'admin' user from a legacy single-password config, once.
export async function seedAdminFromLegacy({ userStore, cfg }) {
  const users = await userStore.list();
  if (users.length === 0 && cfg?.passwordHash) {
    await userStore.add({ username: 'admin', passwordHash: cfg.passwordHash, role: 'admin' });
    return true;
  }
  return false;
}
