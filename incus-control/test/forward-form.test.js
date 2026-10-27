import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { validateForwardForm, buildForwardConfig, FORWARD_PROTOCOLS } from '../lib/forwardForm.js';

describe('forwardForm', () => {
  it('FORWARD_PROTOCOLS exports tcp and udp', () => {
    assert.deepEqual(FORWARD_PROTOCOLS, ['tcp', 'udp']);
  });

  it('validateForwardForm accepts valid forward', () => {
    const v = validateForwardForm({ listenPort: 8080, protocol: 'tcp', targetAddress: '10.0.0.5', targetPort: 80 });
    assert.equal(v.ok, true);
    assert.deepEqual(v.errors, []);
  });

  it('validateForwardForm rejects missing listenPort', () => {
    const v = validateForwardForm({ protocol: 'tcp', targetAddress: '10.0.0.5', targetPort: 80 });
    assert.equal(v.ok, false);
    assert(v.errors.some(e => e.includes('listen port')));
  });

  it('validateForwardForm rejects invalid listenPort', () => {
    const v = validateForwardForm({ listenPort: 0, protocol: 'tcp', targetAddress: '10.0.0.5', targetPort: 80 });
    assert.equal(v.ok, false);
    assert(v.errors.some(e => e.includes('listen port')));
    const v2 = validateForwardForm({ listenPort: 70000, protocol: 'tcp', targetAddress: '10.0.0.5', targetPort: 80 });
    assert.equal(v2.ok, false);
  });

  it('validateForwardForm rejects missing protocol', () => {
    const v = validateForwardForm({ listenPort: 8080, targetAddress: '10.0.0.5', targetPort: 80 });
    assert.equal(v.ok, false);
    assert(v.errors.some(e => e.includes('protocol')));
  });

  it('validateForwardForm rejects invalid protocol', () => {
    const v = validateForwardForm({ listenPort: 8080, protocol: 'icmp', targetAddress: '10.0.0.5', targetPort: 80 });
    assert.equal(v.ok, false);
    assert(v.errors.some(e => e.includes('protocol')));
  });

  it('validateForwardForm rejects missing targetAddress', () => {
    const v = validateForwardForm({ listenPort: 8080, protocol: 'tcp', targetPort: 80 });
    assert.equal(v.ok, false);
    assert(v.errors.some(e => e.includes('target address')));
  });

  it('validateForwardForm rejects missing targetPort', () => {
    const v = validateForwardForm({ listenPort: 8080, protocol: 'tcp', targetAddress: '10.0.0.5' });
    assert.equal(v.ok, false);
    assert(v.errors.some(e => e.includes('target port')));
  });

  it('validateForwardForm rejects invalid targetPort', () => {
    const v = validateForwardForm({ listenPort: 8080, protocol: 'tcp', targetAddress: '10.0.0.5', targetPort: 0 });
    assert.equal(v.ok, false);
  });

  it('buildForwardConfig builds correct config', () => {
    const cfg = buildForwardConfig({ listenPort: 8080, protocol: 'tcp', targetAddress: '10.0.0.5', targetPort: 80, description: 'Web forward' });
    assert.deepEqual(cfg, {
      listen_port: '8080',
      protocol: 'tcp',
      target_address: '10.0.0.5',
      target_port: '80',
      description: 'Web forward',
    });
  });

  it('buildForwardConfig omits empty description', () => {
    const cfg = buildForwardConfig({ listenPort: 8080, protocol: 'tcp', targetAddress: '10.0.0.5', targetPort: 80 });
    assert.equal(cfg.description, undefined);
  });
});