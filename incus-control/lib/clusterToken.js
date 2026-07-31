// The Incus join-token API returns the token components ({ server_name, fingerprint,
// addresses, secret, expires_at }) in the operation's `metadata`. The pasteable token —
// exactly what `incus cluster add` prints and what a joining node consumes — is that
// struct JSON-encoded then base64-encoded.
//
// The join token is a LONG-RUNNING operation (stays "Running" until consumed/expired),
// so the caller must read it from the operation metadata WITHOUT /wait-ing on it.
// This accepts either the operation object (token in `.metadata`) or the token struct
// itself, so it is robust to sync/async response shapes across Incus versions.
export function buildJoinToken(input) {
  if (!input || typeof input !== 'object') return null;
  const meta = (input.metadata && typeof input.metadata === 'object') ? input.metadata : input;
  if (!meta || !meta.server_name || !meta.secret) return null; // must look like a join token
  return Buffer.from(JSON.stringify(meta)).toString('base64');
}
