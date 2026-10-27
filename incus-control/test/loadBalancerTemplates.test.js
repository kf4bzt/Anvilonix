import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { LOAD_BALANCER_TEMPLATES, getTemplate, getTemplateIds } from '../lib/loadBalancerTemplates.js';

describe('loadBalancerTemplates', () => {
  it('LOAD_BALANCER_TEMPLATES exports expected templates', () => {
    const ids = LOAD_BALANCER_TEMPLATES.map(t => t.id);
    assert.deepEqual(ids, ['traefik', 'nginx', 'haproxy', 'caddy', 'custom']);
  });

  it('each template has required fields', () => {
    for (const t of LOAD_BALANCER_TEMPLATES) {
      assert.ok(t.id, 'id required');
      assert.ok(t.name, 'name required');
      assert.ok(t.description, 'description required');
      assert.ok(t.icon, 'icon required');
      assert.ok(t.category, 'category required');
      assert.ok(t.recommendedImage || t.id === 'custom', 'recommendedImage required (except custom)');
      assert.ok(Array.isArray(t.defaultPorts), 'defaultPorts array required');
      assert.ok(t.defaultConfig, 'defaultConfig required');
      assert.ok(Array.isArray(t.envVars), 'envVars array required');
      assert.ok(Array.isArray(t.volumes), 'volumes array required');
      assert.ok(t.profileConfig, 'profileConfig required');
      assert.ok(t.healthCheck, 'healthCheck required');
    }
  });

  it('getTemplate returns correct template by id', () => {
    const t = getTemplate('traefik');
    assert.equal(t.id, 'traefik');
    assert.equal(t.name, 'Traefik');
  });

  it('getTemplate returns undefined for unknown id', () => {
    const t = getTemplate('unknown');
    assert.equal(t, undefined);
  });

  it('getTemplateIds returns all template ids', () => {
    const ids = getTemplateIds();
    assert.deepEqual(ids, ['traefik', 'nginx', 'haproxy', 'caddy', 'custom']);
  });

  it('traefik template has expected ports', () => {
    const t = getTemplate('traefik');
    const ports = t.defaultPorts.map(p => `${p.hostPort}:${p.containerPort}/${p.protocol}`);
    assert(ports.includes('80:80/tcp'));
    assert(ports.includes('443:443/tcp'));
    assert(ports.includes('8080:8080/tcp'));
  });

  it('nginx template has expected ports', () => {
    const t = getTemplate('nginx');
    const ports = t.defaultPorts.map(p => `${p.hostPort}:${p.containerPort}/${p.protocol}`);
    assert(ports.includes('80:80/tcp'));
    assert(ports.includes('443:443/tcp'));
  });

  it('custom template has no recommended image', () => {
    const t = getTemplate('custom');
    assert.equal(t.recommendedImage, '');
    assert.equal(t.defaultPorts.length, 0);
  });
});