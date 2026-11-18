import test from 'node:test';
import assert from 'node:assert/strict';
import { checkBundle, bundlePins } from '../check-bundle.mjs';

const compose = `services:
  incus-control:
    image: \${ANVILONIX_REGISTRY:-registry.example/x}/incus-control:1.0.0
    environment:
      SESSION_SECRET: \${CONTROL_SESSION_SECRET:?Run ./init.sh first}
  anvilonix-hosts:
    profiles: [hosts]
    image: \${ANVILONIX_REGISTRY:-registry.example/x}/anvilonix-hosts:0.4.0
    environment:
      HOSTS_TOKEN: \${HOSTS_TOKEN:?Run ./init.sh first}
`;
const init = 'PROFILES_ALL="hosts"\nSECRETS="CONTROL_SESSION_SECRET HOSTS_TOKEN"\n';
const env = 'CONTROL_SESSION_SECRET=\nHOSTS_TOKEN=\n';
const released = { 'incus-control': '${IMAGE_TAG:-1.0.0}', 'anvilonix-hosts': '${IMAGE_TAG:-0.4.0}' };

test('a consistent bundle passes', () => {
  assert.deepEqual(bundlePins(compose), [{ app: 'incus-control', tag: '1.0.0' }, { app: 'anvilonix-hosts', tag: '0.4.0' }]);
  assert.deepEqual(checkBundle({ compose, env, init, appCompose: (a) => released[a] }).problems, []);
});

test('drift is reported: stale pins, ungenerated or unlisted secrets, mismatched profiles', () => {
  const { problems } = checkBundle({
    compose: compose.replace('anvilonix-hosts:0.4.0', 'anvilonix-hosts:0.3.0').replace('[hosts]', '[hosts, deploy]'),
    env: 'CONTROL_SESSION_SECRET=\n',
    init: 'PROFILES_ALL="hosts"\nSECRETS="CONTROL_SESSION_SECRET"\n',
    appCompose: (a) => released[a],
  });
  assert.ok(problems.includes('anvilonix-hosts: the bundle pins 0.3.0 but the released version is 0.4.0'), problems.join('|'));
  assert.ok(problems.includes('HOSTS_TOKEN is required by compose.yml but init.sh does not generate it'));
  assert.ok(problems.includes('HOSTS_TOKEN is required by compose.yml but missing from .env.example'));
  assert.ok(problems.some((p) => /init.sh accepts profiles \[hosts\] but compose.yml defines \[deploy,hosts\]/.test(p)));
  assert.ok(checkBundle({ compose, env, init, appCompose: () => null }).problems[0].includes('no released version found'));
});
