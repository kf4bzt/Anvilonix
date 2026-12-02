// Keeps an app's compose file honest: the IMAGE_TAG default must equal the
// version in its package.json, so `docker compose up` pulls the release the app
// says it is. Other images in the same file (gateway-access, for example) belong
// to other apps and are ignored.
// Usage: node deploy/ci/check-compose-tag.mjs [app]
import { readFileSync } from 'node:fs';

const root = new URL('../../', import.meta.url);

const escape = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Returns the default tag for `app`'s own image, or null when there is none.
export function composeTag(compose, app) {
  const pattern = new RegExp(`/${escape(app)}:\\$\\{[A-Z0-9_]+:-([^}]+)\\}`, 'm');
  return compose.match(pattern)?.[1].trim() || null;
}

// Returns a human-readable problem, or null when the versions agree.
export function versionDrift(version, tag, app = 'anvilonix-site') {
  if (!tag) return `${app}/docker-compose.yml has no ${app} image with an IMAGE_TAG default`;
  if (tag !== version) return `${app}/docker-compose.yml defaults to ${app}:${tag} but package.json is ${version}`;
  return null;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const app = process.argv[2] || 'anvilonix-site';
  const pkg = JSON.parse(readFileSync(new URL(`${app}/package.json`, root), 'utf8'));
  const compose = readFileSync(new URL(`${app}/docker-compose.yml`, root), 'utf8');
  const tag = composeTag(compose, app);
  const problem = versionDrift(pkg.version, tag, app);
  if (problem) {
    console.error(`Compose tag check failed:\n  - ${problem}`);
    process.exitCode = 1;
  } else {
    console.log(`${app}: compose default ${tag} matches package.json ${pkg.version}.`);
  }
}
