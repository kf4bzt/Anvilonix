import { test, expect } from '@playwright/test';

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
    background: getComputedStyle(document.body).backgroundColor,
    styleTags: document.querySelectorAll('style').length,
    inlineScripts: document.querySelectorAll('script:not([src])').length,
    styleAttrs: document.querySelectorAll('[style]').length,
    scriptRan: document.documentElement.classList.contains('js'),
    detail: document.querySelector('#arch-detail h4')?.textContent ?? null,
  }));

  // The stylesheet is external and actually parsed, not just linked.
  expect(state.sheets).toEqual(['/anvilonix-palette.css', '/site.css']);
  expect(state.rules).toBeGreaterThan(100);
  expect(state.background).toBe('rgb(6, 9, 19)');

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
