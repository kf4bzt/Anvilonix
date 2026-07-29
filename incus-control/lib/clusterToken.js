// The Incus join-token API returns the token components in the operation's `metadata`
// ({ server_name, fingerprint, addresses, secret, expires_at }). The pasteable token —
// exactly what `incus cluster add` prints and what a joining node consumes — is that
// struct JSON-encoded then base64-encoded. (Note: an operation's status_code 401 means
// "Cancelled", e.g. a duplicate token request — NOT an HTTP authorization failure.)
export function buildJoinToken(operation) {
  const meta = operation && operation.metadata;
  if (!meta || typeof meta !== 'object') return null;
  return Buffer.from(JSON.stringify(meta)).toString('base64');
}
