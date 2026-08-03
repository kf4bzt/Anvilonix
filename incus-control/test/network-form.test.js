import test from 'node:test';
import assert from 'node:assert/strict';
import { NETWORK_TYPES, networkFormSchema, buildNetworkConfig, validateNetworkForm, buildNetworkCluster } from '../lib/networkForm.js';

test('schemas exist per type with per-member metadata', () => {
  assert.deepEqual(NETWORK_TYPES, ['bridge', 'ovn', 'macvlan', 'physical']);
  assert.deepEqual(networkFormSchema('macvlan').perMember, ['parent']);
  assert.deepEqual(networkFormSchema('bridge').perMember, []);
  assert.equal(networkFormSchema('nope'), null);
});

test('buildNetworkConfig: top-level name/type/description, rest under config, coerce+omit blanks', () => {
  const b = buildNetworkConfig('bridge', { name: 'br', description: 'd', 'ipv4.address': 'auto', 'ipv4.nat': true, 'ipv6.address': '', 'bridge.mtu': '1500' });
  assert.equal(b.name, 'br'); assert.equal(b.type, 'bridge'); assert.equal(b.description, 'd');
  assert.equal(b.config['ipv4.address'], 'auto');
  assert.equal(b.config['ipv4.nat'], 'true');
  assert.ok(!('ipv6.address' in b.config)); // blank omitted
});

test('buildNetworkConfig edit merges existing + never sends type', () => {
  const existing = { description: 'old', config: { 'ipv4.address': '10.0.0.1/24', 'ipv4.nat': 'true' } };
  const b = buildNetworkConfig('bridge', { description: 'new', 'ipv4.nat': false }, { edit: true, existing });
  assert.equal(b.description, 'new');
  assert.equal(b.config['ipv4.address'], '10.0.0.1/24');  // preserved
  assert.equal(b.config['ipv4.nat'], 'false');            // updated
  assert.ok(!('type' in b) && !('name' in b));
});

test('validateNetworkForm requires name + type-specific keys', () => {
  assert.equal(validateNetworkForm('ovn', { name: 'n', network: 'uplink' }).ok, true);
  assert.equal(validateNetworkForm('ovn', { name: 'n' }).ok, false);          // ovn needs network
  assert.equal(validateNetworkForm('macvlan', { name: 'n' }).ok, false);      // needs parent
  assert.equal(validateNetworkForm('bridge', { name: 'bad name' }).ok, false);
  assert.equal(validateNetworkForm('bridge', { name: 'ok' }).ok, true);
  // clustered: per-member required 'parent' satisfied via perMember rows
  assert.equal(validateNetworkForm('macvlan', { name: 'm' }, [{ target: 'n1', values: { parent: 'ens18' } }]).ok, true);
  assert.equal(validateNetworkForm('macvlan', { name: 'm' }, [{ target: 'n1', values: {} }]).ok, false);
});

test('buildNetworkCluster: macvlan per-member parent + final; bridge pending + final; standalone single', () => {
  const mac = buildNetworkCluster('macvlan', 'm', { mtu: '9000' }, [
    { target: 'n1', values: { parent: 'ens18' } }, { target: 'n2', values: { parent: 'eth0' } },
  ]);
  assert.deepEqual(mac.map((c) => c.target), ['n1', 'n2', null]);
  assert.equal(mac[0].body.config.parent, 'ens18');
  assert.ok(!('parent' in mac[2].body.config));      // final has no per-member key
  assert.equal(mac[2].body.config.mtu, '9000');

  const br = buildNetworkCluster('bridge', 'b', { 'ipv4.address': 'auto' }, [{ target: 'n1', values: {} }, { target: 'n2', values: {} }]);
  assert.deepEqual(br.map((c) => c.target), ['n1', 'n2', null]);   // pending step even with no per-member fields
  assert.deepEqual(br[0].body.config, {});                          // empty pending config
  assert.equal(br[2].body.config['ipv4.address'], 'auto');

  const single = buildNetworkCluster('bridge', 'b', { 'ipv4.address': 'auto' }, []);
  assert.equal(single.length, 1); assert.equal(single[0].target, null);
});
