function emptyDashboardState(serverId) {
  return {
    serverId,
    generatedAt: null,
    instances: [],
    health: null,
    resources: { networks: 0, pools: 0, profiles: 0, localImages: 0 },
    confidence: { infrastructure: null, workloads: [] },
    recovery: {},
    error: null,
  };
}

export function createDashboardState() {
  let selection = 0;
  let requestSequence = 0;
  let latestRequest = null;
  let value = emptyDashboardState(null);

  const isCurrent = (request) => request
    && request.selection === selection
    && request.requestId === latestRequest
    && request.serverId === value.serverId;

  return {
    selectServer(serverId) {
      selection += 1;
      latestRequest = null;
      value = emptyDashboardState(serverId);
      return value;
    },
    beginRequest() {
      requestSequence += 1;
      latestRequest = requestSequence;
      return { serverId: value.serverId, selection, requestId: requestSequence };
    },
    applySnapshot(request, snapshot) {
      if (!isCurrent(request)) return false;
      value = {
        serverId: value.serverId,
        generatedAt: snapshot?.generatedAt || null,
        instances: Array.isArray(snapshot?.instances) ? snapshot.instances : [],
        health: snapshot?.health || null,
        resources: {
          networks: snapshot?.resources?.networks || 0,
          pools: snapshot?.resources?.pools || 0,
          profiles: snapshot?.resources?.profiles || 0,
          localImages: snapshot?.resources?.localImages || 0,
        },
        confidence: snapshot?.confidence || { infrastructure: null, workloads: [] },
        recovery: snapshot?.recovery || {},
        error: null,
      };
      return true;
    },
    applyFailure(request, error) {
      if (!isCurrent(request)) return false;
      value = { ...value, error };
      return true;
    },
    current() {
      return value;
    },
  };
}
