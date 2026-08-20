import test from 'node:test';
import assert from 'node:assert/strict';
import { formatPrometheusMetrics } from '../lib/prometheusMetrics.js';

test('formatPrometheusMetrics with no servers, alerts, or backup runs', () => {
  const text = formatPrometheusMetrics({});
  assert.match(text, /^incus_control_up 1$/m);
  assert.match(text, /^incus_control_servers_total 0$/m);
  assert.match(text, /^incus_control_alerts_active\{severity="critical"\} 0$/m);
  assert.match(text, /^incus_control_alerts_active\{severity="warning"\} 0$/m);
  assert.equal(text.includes('incus_control_server_reachable{'), false);
  assert.match(text, /^incus_control_backup_runs_recorded\{status="success"\} 0$/m);
  assert.match(text, /^incus_control_backup_runs_recorded\{status="failed"\} 0$/m);
  assert.equal(text.includes('incus_control_backup_last_run_success{'), false);
  assert.equal(text.includes('incus_control_backup_last_run_timestamp_seconds{'), false);
});

test('formatPrometheusMetrics defaults the build info gauge to "unknown" when no buildInfo is given', () => {
  const text = formatPrometheusMetrics({});
  assert.match(text, /^incus_control_build_info\{version="unknown",node_version="unknown"\} 1$/m);
});

test('formatPrometheusMetrics reports the build info gauge from the given version and node version', () => {
  const text = formatPrometheusMetrics({ buildInfo: { version: '0.2.0-alpha.30', nodeVersion: 'v22.11.0' } });
  assert.match(text, /^incus_control_build_info\{version="0\.2\.0-alpha\.30",node_version="v22\.11\.0"\} 1$/m);
});

test('formatPrometheusMetrics reports one gauge per registered server, reachable=1 by default', () => {
  const text = formatPrometheusMetrics({ servers: [{ id: 's1', name: 'tardis-lab' }, { id: 's2', name: 'blue-box' }] });
  assert.match(text, /^incus_control_servers_total 2$/m);
  assert.match(text, /^incus_control_server_reachable\{server="tardis-lab",server_id="s1"\} 1$/m);
  assert.match(text, /^incus_control_server_reachable\{server="blue-box",server_id="s2"\} 1$/m);
});

test('formatPrometheusMetrics marks a server unreachable only when it has an active server-unreachable alert', () => {
  const servers = [{ id: 's1', name: 'tardis-lab' }, { id: 's2', name: 'blue-box' }];
  const activeAlerts = [{ rule: 'server-unreachable', serverId: 's1', severity: 'critical' }];
  const text = formatPrometheusMetrics({ servers, activeAlerts });
  assert.match(text, /^incus_control_server_reachable\{server="tardis-lab",server_id="s1"\} 0$/m);
  assert.match(text, /^incus_control_server_reachable\{server="blue-box",server_id="s2"\} 1$/m);
});

test('formatPrometheusMetrics counts active alerts by severity, ignoring unknown severities', () => {
  const activeAlerts = [
    { rule: 'storage-pressure', serverId: 's1', severity: 'warning' },
    { rule: 'storage-pressure', serverId: 's1', severity: 'warning' },
    { rule: 'server-unreachable', serverId: 's1', severity: 'critical' },
    { rule: 'something-else', serverId: 's1', severity: 'info' }, // not one of the two tracked severities
  ];
  const text = formatPrometheusMetrics({ activeAlerts });
  assert.match(text, /^incus_control_alerts_active\{severity="critical"\} 1$/m);
  assert.match(text, /^incus_control_alerts_active\{severity="warning"\} 2$/m);
});

test('formatPrometheusMetrics breaks down active alerts by server, rule, and severity', () => {
  const servers = [{ id: 's1', name: 'tardis-lab' }];
  const activeAlerts = [
    { rule: 'storage-pressure', serverId: 's1', severity: 'warning' },
    { rule: 'storage-pressure', serverId: 's1', severity: 'warning' },
    { rule: 'storage-pressure', serverId: 's1', severity: 'critical' },
    { rule: 'server-unreachable', serverId: 's1', severity: 'critical' },
  ];
  const text = formatPrometheusMetrics({ servers, activeAlerts });
  assert.match(text, /^incus_control_alerts_active_by_rule\{server="tardis-lab",server_id="s1",rule="storage-pressure",severity="warning"\} 2$/m);
  assert.match(text, /^incus_control_alerts_active_by_rule\{server="tardis-lab",server_id="s1",rule="storage-pressure",severity="critical"\} 1$/m);
  assert.match(text, /^incus_control_alerts_active_by_rule\{server="tardis-lab",server_id="s1",rule="server-unreachable",severity="critical"\} 1$/m);
});

test('formatPrometheusMetrics falls back to the server id in the by-rule breakdown when the server is no longer registered', () => {
  const activeAlerts = [{ rule: 'storage-pressure', serverId: 'deleted-server-id', severity: 'warning' }];
  const text = formatPrometheusMetrics({ servers: [], activeAlerts });
  assert.match(text, /^incus_control_alerts_active_by_rule\{server="deleted-server-id",server_id="deleted-server-id",rule="storage-pressure",severity="warning"\} 1$/m);
});

test('formatPrometheusMetrics escapes quotes/backslashes in a server name so the label stays well-formed', () => {
  const text = formatPrometheusMetrics({ servers: [{ id: 's1', name: 'weird "name"\\here' }] });
  assert.match(text, /server="weird \\"name\\"\\\\here"/);
});

test('formatPrometheusMetrics counts recorded backup runs by outcome, ignoring unknown statuses', () => {
  const backupRuns = [
    { serverId: 's1', instance: 'web', status: 'success', finishedAt: '2026-01-03T00:00:00Z' },
    { serverId: 's1', instance: 'db', status: 'failed', finishedAt: '2026-01-02T00:00:00Z' },
    { serverId: 's1', instance: 'web', status: 'success', finishedAt: '2026-01-01T00:00:00Z' }, // older run of the same instance
    { serverId: 's1', instance: 'db', status: 'queued', finishedAt: '2026-01-01T00:00:00Z' }, // not success/failed
  ];
  const text = formatPrometheusMetrics({ backupRuns });
  assert.match(text, /^incus_control_backup_runs_recorded\{status="success"\} 2$/m);
  assert.match(text, /^incus_control_backup_runs_recorded\{status="failed"\} 1$/m);
});

test('formatPrometheusMetrics reports only the most recent run per server/instance for the last-run gauges (input is newest-first)', () => {
  const backupRuns = [
    { serverId: 's1', instance: 'web', status: 'failed', finishedAt: '2026-01-03T00:00:00Z' }, // most recent for web
    { serverId: 's1', instance: 'web', status: 'success', finishedAt: '2026-01-01T00:00:00Z' }, // older — must be ignored
  ];
  const text = formatPrometheusMetrics({ servers: [{ id: 's1', name: 'tardis-lab' }], backupRuns });
  const successLines = text.split('\n').filter((l) => l.startsWith('incus_control_backup_last_run_success{'));
  assert.equal(successLines.length, 1);
  assert.match(successLines[0], /server="tardis-lab",server_id="s1",instance="web"\} 0$/);
});

test('formatPrometheusMetrics.backup_last_run_timestamp_seconds uses finishedAt, falling back to startedAt, then timestamp', () => {
  const backupRuns = [
    { serverId: 's1', instance: 'a', status: 'success', finishedAt: '2026-01-01T00:00:10Z', startedAt: '2026-01-01T00:00:00Z' },
    { serverId: 's1', instance: 'b', status: 'success', startedAt: '2026-01-01T00:01:00Z' }, // no finishedAt
    { serverId: 's1', instance: 'c', status: 'success', timestamp: '2026-01-01T00:02:00Z' }, // neither finishedAt nor startedAt
  ];
  const text = formatPrometheusMetrics({ backupRuns });
  assert.match(text, new RegExp(`instance="a"\\} ${Math.round(Date.parse('2026-01-01T00:00:10Z') / 1000)}$`, 'm'));
  assert.match(text, new RegExp(`instance="b"\\} ${Math.round(Date.parse('2026-01-01T00:01:00Z') / 1000)}$`, 'm'));
  assert.match(text, new RegExp(`instance="c"\\} ${Math.round(Date.parse('2026-01-01T00:02:00Z') / 1000)}$`, 'm'));
});

test('formatPrometheusMetrics omits the timestamp gauge for a run with no usable date, but still emits the success gauge', () => {
  const backupRuns = [{ serverId: 's1', instance: 'a', status: 'success' }];
  const text = formatPrometheusMetrics({ backupRuns });
  assert.equal(text.includes('incus_control_backup_last_run_timestamp_seconds{'), false);
  assert.match(text, /incus_control_backup_last_run_success\{server="",server_id="s1",instance="a"\} 1/);
});

test('formatPrometheusMetrics emits a confidence gauge only for a server with a cached score', () => {
  const servers = [{ id: 's1', name: 'tardis-lab' }, { id: 's2', name: 'blue-box' }];
  const confidenceByServerId = { s1: { score: 88, label: 'Good', evaluatedAt: '2026-01-01T00:00:00Z' } };
  const text = formatPrometheusMetrics({ servers, confidenceByServerId });
  assert.match(text, /^incus_control_confidence_score\{server="tardis-lab",server_id="s1"\} 88$/m);
  const scoreLines = text.split('\n').filter((l) => l.startsWith('incus_control_confidence_score{'));
  assert.equal(scoreLines.length, 1); // blue-box (s2) has no cached score, so it must not appear here
});

test('formatPrometheusMetrics.confidence_last_evaluated_timestamp_seconds reflects evaluatedAt', () => {
  const servers = [{ id: 's1', name: 'tardis-lab' }];
  const confidenceByServerId = { s1: { score: 88, label: 'Good', evaluatedAt: '2026-01-01T00:00:00Z' } };
  const text = formatPrometheusMetrics({ servers, confidenceByServerId });
  assert.match(text, new RegExp(`incus_control_confidence_last_evaluated_timestamp_seconds\\{server="tardis-lab",server_id="s1"\\} ${Math.round(Date.parse('2026-01-01T00:00:00Z') / 1000)}$`, 'm'));
});

test('formatPrometheusMetrics drops a cached confidence entry for a server that is no longer registered', () => {
  const confidenceByServerId = { 'deleted-server-id': { score: 40, label: 'At risk', evaluatedAt: '2026-01-01T00:00:00Z' } };
  const text = formatPrometheusMetrics({ servers: [], confidenceByServerId });
  assert.equal(text.includes('incus_control_confidence_score{'), false);
});

test('formatPrometheusMetrics emits an input/output token gauge pair per provider from jarvisUsageByProvider', () => {
  const jarvisUsageByProvider = { anthropic: { inputTokens: 1000, outputTokens: 200, turns: 5 }, openai: { inputTokens: 50, outputTokens: 10, turns: 1 } };
  const text = formatPrometheusMetrics({ jarvisUsageByProvider });
  assert.match(text, /^incus_control_jarvis_tokens_total\{provider="anthropic",direction="input"\} 1000$/m);
  assert.match(text, /^incus_control_jarvis_tokens_total\{provider="anthropic",direction="output"\} 200$/m);
  assert.match(text, /^incus_control_jarvis_tokens_total\{provider="openai",direction="input"\} 50$/m);
  assert.match(text, /^incus_control_jarvis_tokens_total\{provider="openai",direction="output"\} 10$/m);
});

test('formatPrometheusMetrics emits no jarvis token lines when no usage has been recorded', () => {
  const text = formatPrometheusMetrics({});
  assert.equal(text.includes('incus_control_jarvis_tokens_total{'), false);
});

test('formatPrometheusMetrics output includes HELP/TYPE lines and ends with a trailing blank line', () => {
  const text = formatPrometheusMetrics({});
  assert.match(text, /# HELP incus_control_up/);
  assert.match(text, /# TYPE incus_control_up gauge/);
  assert.match(text, /# HELP incus_control_alerts_active/);
  assert.equal(text.endsWith('\n'), true);
});
