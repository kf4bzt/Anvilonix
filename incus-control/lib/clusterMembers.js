// Auto-detects clustering and resolves a real perMember array from the
// cluster's actual member list, so a caller never has to know or guess member
// names. Any failure (server genuinely isn't clustered, or the client fake
// used in a test doesn't implement getCluster/listClusterMembers at all)
// degrades to perMember: [] — the single-server path, a safe fallback since a
// truly-clustered target will then just surface Incus's own real "not pending
// on any node" error at approval time. Shared by the Jarvis write-tool
// proposal path (routes/assistant.js) and the GitOps reconciler
// (lib/gitopsReconciler.js), since both need to turn a declared
// {memberName: values} map into real cluster targets via a live client call.
export async function resolvePerMember(client, directiveSpecPerMember) {
  try {
    const cluster = await client.getCluster();
    if (!cluster || !cluster.enabled) return [];
    const raw = await client.listClusterMembers();
    const memberNames = (Array.isArray(raw) ? raw : []).map((m) => m.server_name || m.name);
    return memberNames.map((name) => ({ target: name, values: (directiveSpecPerMember && directiveSpecPerMember[name]) || {} }));
  } catch {
    return [];
  }
}
