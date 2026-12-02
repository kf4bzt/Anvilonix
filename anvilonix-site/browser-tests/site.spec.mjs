import { readFileSync } from 'node:fs';

import { test, expect } from '@playwright/test';

// Injected through CDP so the strict CSP stays untouched (the policy test proves
// an inline <script> element would be blocked).
const AXE = readFileSync(new URL('../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8');

const BUILD_LINE = /site v\d+\.\d+\.\d+(?: · [0-9a-f]{7,40})? · built \d{4}-\d{2}-\d{2}/;

function collectErrors(page) {
  const errors = [];
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', error => errors.push(error.message));
  return errors;
}

test('renders its external assets, build line, and no console errors', async ({ page }) => {
  const errors = collectErrors(page);

  const response = await page.goto('/');
  expect(response.status()).toBe(200);
  await page.waitForLoadState('networkidle');

  const state = await page.evaluate(() => ({
    sheets: [...document.styleSheets].map(sheet => sheet.href && new URL(sheet.href).pathname),
    rules: [...document.styleSheets].reduce((total, sheet) => {
      try { return total + sheet.cssRules.length; } catch { return total; }
    }, 0),
    styleTags: document.querySelectorAll('style').length,
    inlineScripts: document.querySelectorAll('script:not([src])').length,
    styleAttrs: document.querySelectorAll('[style]').length,
    scriptRan: document.documentElement.classList.contains('js'),
    detail: document.querySelector('#arch-detail h3')?.textContent ?? null,
  }));

  // The stylesheet is external and actually parsed, not just linked.
  expect(state.sheets).toEqual(['/anvilonix-palette.css', '/site.css']);
  expect(state.rules).toBeGreaterThan(100);

  // No inline code, or the strict policy would need 'unsafe-inline'.
  expect(state.styleTags).toBe(0);
  expect(state.inlineScripts).toBe(0);
  expect(state.styleAttrs).toBe(0);

  // site.js was allowed to run and populate the page.
  expect(state.scriptRan).toBe(true);
  expect(state.detail).toBe('Browser');

  const build = page.locator('#build');
  await expect(build).toBeVisible();
  await expect(build).toHaveText(BUILD_LINE);

  // The hero counts follow suite-facts.json rather than markup of their own.
  const facts = await (await page.request.get('/suite-facts.json')).json();
  await expect(page.locator('[data-fact="apps"]')).toHaveText(String(facts.apps.length));
  await expect(page.locator('[data-fact="templates"]')).toHaveText(`${facts.templates}+`);

  expect(errors).toEqual([]);
});

test('the CSP header blocks injected scripts', async ({ page }) => {
  const response = await page.goto('/');
  const csp = response.headers()['content-security-policy'] ?? '';

  expect(csp).toContain("script-src 'self'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain("object-src 'none'");

  const probe = await page.evaluate(async () => {
    const violations = [];
    document.addEventListener('securitypolicyviolation', event => {
      violations.push(event.violatedDirective || event.effectiveDirective);
    });

    const inline = document.createElement('script');
    inline.textContent = 'window.__inlineRan = true;';
    document.head.append(inline);

    const fromData = document.createElement('script');
    fromData.src = 'data:text/javascript,window.__dataRan=true';
    document.head.append(fromData);

    await new Promise(resolve => setTimeout(resolve, 150));
    return {
      inlineRan: window.__inlineRan === true,
      dataRan: window.__dataRan === true,
      violations,
    };
  });

  // Enforcement, not just the header: no injected code executed.
  expect(probe.inlineRan).toBe(false);
  expect(probe.dataRan).toBe(false);
  expect(probe.violations.some(directive => directive.startsWith('script-src'))).toBe(true);
});

test('passes an axe-core scan on every suite tab panel', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(AXE);

  // Text sits on solid surfaces only (no gradients behind or inside it), so axe
  // can measure every colour. Only motion is disabled: a scan taken mid-fade
  // would compare against transient tab colours rather than the final ones.
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync('*{transition:none!important;animation:none!important}');
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });

  const options = {
    runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
    resultTypes: ['violations', 'incomplete'],
  };
  // Axe skips hidden content, so each tab is activated and the whole page is
  // scanned again; scanning an element context instead drops rules such as
  // colour contrast. Repeated page-level findings are collapsed by id and target.
  const scan = () => page.evaluate(async (options) => {
    const serious = (rule) => ['serious', 'critical'].includes(rule.impact);
    const toFinding = (rule) => ({
      id: rule.id,
      impact: rule.impact,
      help: rule.help,
      count: rule.nodes.length,
      targets: rule.nodes.slice(0, 2).flatMap((node) => node.target),
    });
    const result = await window.axe.run(document, options);
    return [
      ...result.violations.filter(serious).map(toFinding),
      // An unresolved contrast check is a failure too: a gradient background must
      // not let a real contrast problem go untested.
      ...result.incomplete.filter((rule) => rule.id === 'color-contrast' && serious(rule)).map(toFinding),
    ];
  }, options);

  const seen = new Map();
  const collect = (violations) => {
    for (const violation of violations) {
      seen.set(`${violation.id}|${JSON.stringify(violation.targets)}`, violation);
    }
  };

  collect(await scan());
  for (const name of ['dashboard', 'deploy', 'monitoring', 'backups']) {
    await page.locator(`#tab-${name}`).click();
    await expect(page.locator(`#panel-${name}`)).toBeVisible();
    await page.evaluate(() => window.scrollTo(0, 0));
    collect(await scan());
  }

  expect([...seen.values()]).toEqual([]);
});

test('honours prefers-reduced-motion', async ({ page }) => {
  const motionStyles = () => page.evaluate(() => ({
    scroll: getComputedStyle(document.documentElement).scrollBehavior,
    pulse: getComputedStyle(document.querySelector('.pill .dot')).animationName,
    panel: getComputedStyle(document.querySelector('.panel.active')).animationName,
    reveal: getComputedStyle(document.querySelector('#what')).transitionDuration,
  }));

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.goto('/');
  const normal = await motionStyles();
  expect(normal).toMatchObject({ scroll: 'smooth', pulse: 'pulse', panel: 'fade' });
  expect(normal.reveal).not.toBe('0s');

  await page.emulateMedia({ reducedMotion: 'reduce' });
  expect(await motionStyles()).toEqual({ scroll: 'auto', pulse: 'none', panel: 'none', reveal: '0s' });
});

test('keeps every visible label off gradient backgrounds', async ({ page }) => {
  await page.goto('/');

  // Text is measured against a gradient only if none of its ancestors (or their
  // decorative pseudo-elements) paint one behind it. This is the invariant that
  // lets the axe scan above measure real contrast instead of incompletes.
  const gradientBackings = () => page.evaluate(() => {
    const paintsGradient = value => /gradient\(/.test(value);
    const describe = element => {
      const classes = [...element.classList].map(name => `.${name}`).join('');
      return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${classes}`;
    };
    const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
    const findings = new Map();
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.nodeValue.trim();
      const element = node.parentElement;
      if (!text || !element || skip.has(element.tagName)) continue;

      // Hidden panels and display:none content have no rendered text boxes.
      const range = document.createRange();
      range.selectNodeContents(node);
      if (range.getClientRects().length === 0) continue;
      if (getComputedStyle(element).visibility === 'hidden') continue;

      for (let current = element; current; current = current.parentElement) {
        const add = (source) => findings.set(`${describe(current)}|${source}|${text.slice(0, 40)}`, {
          element: describe(current),
          text: text.slice(0, 60),
          source,
        });

        if (paintsGradient(getComputedStyle(current).backgroundImage)) {
          add('background');
          break;
        }
        for (const pseudo of ['::before', '::after']) {
          const style = getComputedStyle(current, pseudo);
          if (!['none', 'normal'].includes(style.content) && paintsGradient(style.backgroundImage)) add(pseudo);
        }
      }
    }
    return [...findings.values()];
  });

  expect(await gradientBackings()).toEqual([]);
  for (const name of ['dashboard', 'deploy', 'monitoring', 'backups']) {
    await page.locator(`#tab-${name}`).click();
    await expect(page.locator(`#panel-${name}`)).toBeVisible();
    expect(await gradientBackings()).toEqual([]);
  }
});

test('the skip link focuses main and the scroll spy marks the current section', async ({ page }) => {
  await page.goto('/');

  await page.keyboard.press('Tab');
  await expect(page.locator('a.skip')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('main')).toBeFocused();

  await page.evaluate(() => document.getElementById('compare').scrollIntoView({ block: 'center' }));
  const current = page.locator('.navlinks a[aria-current="true"]');
  await expect(current).toHaveCount(1);
  await expect(current).toHaveAttribute('href', '#compare');
});

test('moves between suite tabs with Arrow, Home, and End, and swaps the panel', async ({ page }) => {
  await page.goto('/');

  const tab = name => page.locator(`#tab-${name}`);
  const panel = name => page.locator(`#panel-${name}`);
  const expectSelected = async name => {
    await expect(tab(name)).toBeFocused();
    await expect(tab(name)).toHaveAttribute('aria-selected', 'true');
    await expect(tab(name)).toHaveAttribute('tabindex', '0');
    await expect(page.locator('[role="tab"][aria-selected="true"]')).toHaveCount(1);
    await expect(panel(name)).toBeVisible();
    await expect(page.locator('[role="tabpanel"]:visible')).toHaveCount(1);
  };

  await tab('control').focus();
  await page.keyboard.press('ArrowRight');
  await expectSelected('dashboard');
  await page.keyboard.press('ArrowRight');
  await expectSelected('deploy');
  await page.keyboard.press('ArrowLeft');
  await expectSelected('dashboard');
  await page.keyboard.press('End');
  await expectSelected('backups');
  await page.keyboard.press('Home');
  await expectSelected('control');
});

test('exposes the selected layer and goal, and focuses the mobile menu', async ({ page }) => {
  const errors = collectErrors(page);
  await page.goto('/');

  await expect(page.locator('.node')).toHaveCount(7);
  await expect(page.locator('.node[aria-pressed="true"]')).toHaveCount(1);

  await page.locator('.node[data-mod="control"]').click();
  await expect(page.locator('.node[data-mod="control"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.node[aria-pressed="true"]')).toHaveCount(1);
  await expect(page.locator('#arch-detail h3')).toHaveText('Incus Control');

  await expect(page.locator('.goal')).toHaveCount(5);
  await page.locator('.goal[data-goal="monitoring"]').click();
  await expect(page.locator('.goal[data-goal="monitoring"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.goal[aria-pressed="true"]')).toHaveCount(1);
  await expect(page.locator('#reco-out h3')).toHaveText('Start with Anvilonix Monitoring');

  await page.setViewportSize({ width: 390, height: 800 });
  const burger = page.locator('#burger');
  await expect(burger).toBeVisible();
  await expect(burger).toHaveAttribute('aria-expanded', 'false');

  await burger.click();
  await expect(burger).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#navlinks')).toHaveClass(/open/);
  await expect(page.locator('#navlinks a').first()).toBeFocused();

  await page.keyboard.press('Escape');
  await expect(burger).toHaveAttribute('aria-expanded', 'false');
  await expect(page.locator('#navlinks')).not.toHaveClass(/open/);
  await expect(burger).toBeFocused();

  expect(errors).toEqual([]);
});
