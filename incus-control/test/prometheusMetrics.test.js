import test from 'node:test';
import assert from 'node:assert/strict';
import { formatPrometheusMetrics } from '../lib/prometheusMetrics.js';

test('formatPrometheusMetrics with no servers and no alerts', () => {
  const text = formatPrometheusMetrics({});
  assert.match(text, /^incus_control_up 1$/m);
  assert.match(text, /^incus_control_servers_total 0$/m);
  assert.match(text, /^incus_control_alerts_active\{severity="critical"\} 0$/m);
  assert.match(text, /^incus_control_alerts_active\{severity="warning"\} 0$/m);
  assert.equal(text.includes('incus_control_server_reachable{'), false);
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

test('formatPrometheusMetrics escapes quotes/backslashes in a server name so the label stays well-formed', () => {
  const text = formatPrometheusMetrics({ servers: [{ id: 's1', name: 'weird "name"\\here' }] });
  assert.match(text, /server="weird \\"name\\"\\\\here"/);
});

test('formatPrometheusMetrics output includes HELP/TYPE lines and ends with a trailing blank line', () => {
  const text = formatPrometheusMetrics({});
  assert.match(text, /# HELP incus_control_up/);
  assert.match(text, /# TYPE incus_control_up gauge/);
  assert.match(text, /# HELP incus_control_alerts_active/);
  assert.equal(text.endsWith('\n'), true);
});
