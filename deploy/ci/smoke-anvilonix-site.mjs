// Runs against a booted anvilonix-site container (Node is the image runtime), so
// it checks what packaging can break: the facts file and build identity actually
// ship, the hero is wired to them, and the strict headers survive the image.
// In CI: deploy/ci/smoke-anvilonix-site.sh copies this into the container and runs it.
// Locally: SITE_URL=http://127.0.0.1:3000 node deploy/ci/smoke-anvilonix-site.mjs 0.1.3
const base = process.env.SITE_URL || 'http://127.0.0.1:8080';
const [expectedVersion, rawRevision] = process.argv.slice(2);
// build-info.cjs stores no revision when the build had no commit (local builds).
const expectedRevision = rawRevision || null;

const is = (condition, message) => {
  if (!condition) throw new Error(message);
};

// The container may still be starting when the first request arrives.
async function get(path, attempts = 50) {
  let last = 'no response';
  for (let i = 0; i < attempts; i++) {
    try {
      const response = await fetch(base + path);
      if (response.ok) return response;
      last = `${path} -> ${response.status}`;
    } catch (error) {
      last = `${path} -> ${error.message}`;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`the image never answered: ${last}`);
}

async function main() {
  const health = await (await get('/healthz')).json();
  is(health.ok === true && health.app === 'anvilonix-site', '/healthz does not report the site');

  const factsResponse = await get('/suite-facts.json');
  is((factsResponse.headers.get('content-type') || '').includes('application/json'), '/suite-facts.json has the wrong content type');
  const facts = await factsResponse.json();
  is(Array.isArray(facts.apps) && facts.apps.length > 0, '/suite-facts.json ships no apps');
  is(Number.isInteger(facts.templates) && facts.templates > 0, '/suite-facts.json ships no template count');

  const pageResponse = await get('/');
  const csp = pageResponse.headers.get('content-security-policy') || '';
  is(csp.includes("script-src 'self'"), 'the image serves the page without the strict script-src');
  is(!csp.includes('unsafe-inline'), 'the image CSP allows inline script');
  const html = await pageResponse.text();
  is(html.includes('<main id="main" tabindex="-1">'), 'the image page lost its focusable <main>');

  const stat = (fact) => {
    const tag = html.match(new RegExp(`<[^>]+data-fact="${fact}"[^>]*>`))?.[0] ?? '';
    return Number(tag.match(/data-count="(\d+)"/)?.[1]);
  };
  is(stat('apps') === facts.apps.length, `the hero shows ${stat('apps')} apps but the image ships ${facts.apps.length}`);
  is(stat('templates') === facts.templates, `the hero shows ${stat('templates')} templates but the image ships ${facts.templates}`);

  const script = await (await get('/site.js')).text();
  is(script.includes('/suite-facts.json'), 'the image site.js no longer reads the facts file');
  await get('/site.css');

  const build = await (await get('/build-info.json')).json();
  is(build.version === expectedVersion, `build-info says version ${build.version}, expected ${expectedVersion}`);
  is(build.revision === expectedRevision, `build-info says revision ${build.revision}, expected ${expectedRevision}`);
  is(!Number.isNaN(Date.parse(build.builtAt)), 'build-info has no usable build time');

  console.log(`Image smoke OK: site ${build.version} @ ${String(build.revision ?? 'unknown').slice(0, 7)}, ${facts.apps.length} apps, ${facts.templates} templates`);
}

main().catch((error) => {
  console.error(`Image smoke failed: ${error.message}`);
  process.exit(1);
});
