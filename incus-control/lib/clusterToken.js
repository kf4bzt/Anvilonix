// Build the pasteable cluster join token from the Incus operation returned by
// POST /1.0/cluster/members.
//
// Shape confirmed against the live API: the operation object carries the token struct
// in its `metadata` field, using CAMELCASE keys:
//   { serverName, fingerprint, addresses, secret, expiresAt }
// But the token a joining node consumes (what `incus cluster add` prints) is that struct
// SNAKE_CASE, base64-encoded:
//   base64( {"server_name","fingerprint","addresses","secret","expires_at"} )
//
// A join token is a long-running operation (stays "Running" until consumed/expired), so
// the caller must read this from the initial async response WITHOUT /wait-ing. This
// accepts the operation object (token in `.metadata`) or the token struct directly, and
// tolerates either camelCase or snake_case field names.
export function buildJoinToken(input) {
  if (!input || typeof input !== 'object') return null;
  const m = (input.metadata && typeof input.metadata === 'object') ? input.metadata : input;
  if (!m || typeof m !== 'object') return null;
  const serverName = m.server_name ?? m.serverName;
  const secret = m.secret;
  if (!serverName || !secret) return null; // must look like a join token
  const token = {
    server_name: serverName,
    fingerprint: m.fingerprint,
    addresses: m.addresses,
    secret,
    expires_at: m.expires_at ?? m.expiresAt,
  };
  return Buffer.from(JSON.stringify(token)).toString('base64');
}
