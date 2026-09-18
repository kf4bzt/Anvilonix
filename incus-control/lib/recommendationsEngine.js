const PRIORITY_ORDER = Object.freeze({ critical: 4, high: 3, medium: 2, low: 1 });

const DEFAULT_ACTIONS = Object.freeze({
  state: { action: 'Review workload state', estimatedMinutes: 3, priority: 'high' },
  recovery: { action: 'Create a recovery point', estimatedMinutes: 2, priority: 'high' },
  offsiteBackup: { action: 'Configure or re-run off-site backup', estimatedMinutes: 5, priority: 'high' },
  host: { action: 'Review host health', estimatedMinutes: 5, priority: 'high' },
  storage: { action: 'Review storage capacity', estimatedMinutes: 10, priority: 'high' },
  network: { action: 'Review network attachment', estimatedMinutes: 5, priority: 'medium' },
  resources: { action: 'Inspect resource pressure', estimatedMinutes: 8, priority: 'medium' },
  maintenance: { action: 'Review maintenance status', estimatedMinutes: 10, priority: 'low' },
});

export function buildWorkloadRecommendations(factors = [], workload = '') {
  return factors
    .filter((factor) => factor?.recommendation && factor.maximum > factor.earned)
    .map((factor) => {
      const defaults = DEFAULT_ACTIONS[factor.key] || { action: 'Review this signal', estimatedMinutes: 5, priority: 'medium' };
      const potentialGain = factor.maximum - factor.earned;
      const priority = potentialGain >= 10 ? 'critical' : potentialGain >= 6 ? 'high' : defaults.priority;
      return {
        id: `${workload || 'workload'}:${factor.key}`,
        workload,
        category: factor.label,
        signal: factor.key,
        title: defaults.action,
        text: factor.recommendation,
        reason: factor.reason,
        priority,
        estimatedMinutes: defaults.estimatedMinutes,
        potentialGain,
      };
    })
    .sort((a, b) => (PRIORITY_ORDER[b.priority] - PRIORITY_ORDER[a.priority]) || (b.potentialGain - a.potentialGain));
}

export function prioritizeInfrastructureRecommendations(workloads = [], limit = 8) {
  return workloads
    .flatMap((item) => (item?.confidence?.recommendations || []).map((recommendation) => ({ ...recommendation, workload: recommendation.workload || item.name })))
    .sort((a, b) => (PRIORITY_ORDER[b.priority] - PRIORITY_ORDER[a.priority]) || (b.potentialGain - a.potentialGain))
    .slice(0, limit);
}
