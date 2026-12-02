import { test, expect } from '@playwright/test';

import { findClippedContent, inspectFocusState, inspectNavTarget, measureTargets } from './guards.mjs';

async function horizontalOverflow(page) {
  return page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
}

async function expectNoHorizontalOverflow(page) {
  const width = await horizontalOverflow(page);
  expect(Math.max(width.document, width.body), JSON.stringify(width)).toBeLessThanOrEqual(width.viewport + 1);
}

async function expectNoClippedContent(page) {
  await expectNoHorizontalOverflow(page);
  const result = await page.evaluate(findClippedContent);
  // Guard against the helper silently matching nothing after a markup change.
  expect(result.checkedText).toBeGreaterThan(50);
  expect(result.checkedElements).toBeGreaterThan(10);
  expect(result.clipped).toEqual([]);
}

test('reflows at 320px without clipping content', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/');

  await expectNoClippedContent(page);
  await expect(page.locator('#hero-title')).toBeVisible();
});

test('survives 200% text scaling without clipping content', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');

  // Snapshot every computed size first: setting a parent's font-size would
  // otherwise change the computed size of its children before they are read.
  const scaled = await page.evaluate(() => {
    const sizes = [...document.querySelectorAll('*')].map(element => [element, parseFloat(getComputedStyle(element).fontSize)]);
    for (const [element, size] of sizes) {
      if (size) element.style.setProperty('font-size', `${size * 2}px`, 'important');
    }
    return { body: getComputedStyle(document.body).fontSize, heading: getComputedStyle(document.querySelector('h1')).fontSize };
  });
  expect(Number.parseFloat(scaled.body)).toBe(32);
  expect(Number.parseFloat(scaled.heading)).toBeGreaterThan(Number.parseFloat(scaled.body));

  await expectNoClippedContent(page);
});

test('survives the WCAG text-spacing overrides', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      '*{line-height:1.5!important;letter-spacing:.12em!important;word-spacing:.16em!important}' +
      'p{margin-bottom:2em!important}',
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  });

  await expectNoClippedContent(page);
});

test('keeps interactive targets at least 24px on desktop and mobile', async ({ page }) => {
  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    const result = await page.evaluate(measureTargets);
    expect(result.measured, JSON.stringify(viewport)).toBeGreaterThan(20);
    expect(result.undersized, JSON.stringify(viewport)).toEqual([]);
  }
});

test('keeps in-page nav targets clear of the sticky header', async ({ page }) => {
  const failures = [];

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');

  const links = page.locator('header.nav .navlinks a[href^="#"], footer .suite-links a[href^="#"]');
  const count = await links.count();
  const desktopTargets = new Set();

  for (let index = 0; index < count; index++) {
    const link = links.nth(index);
    const href = await link.getAttribute('href');
    if (desktopTargets.has(href)) continue;
    desktopTargets.add(href);

    await link.scrollIntoViewIfNeeded();
    await link.click();
    await page.waitForFunction(hash => window.location.hash === hash, href);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    const state = await page.evaluate(inspectNavTarget, href);
    if (state.reason || state.obscured) failures.push({ viewport: 'desktop', href, ...state });
  }

  // The header and footer both link to real sections; guard against an empty run.
  expect(desktopTargets.size).toBeGreaterThan(5);

  // At 390px the nav lives behind the burger: open it, then activate every link.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const mobileHrefs = await page.locator('#navlinks a[href^="#"]').evaluateAll(elements => (
    elements.map(element => element.getAttribute('href'))
  ));
  expect(mobileHrefs.length).toBeGreaterThan(5);

  for (const href of mobileHrefs) {
    await page.locator('#burger').click();
    await expect(page.locator('#navlinks')).toHaveClass(/open/);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('#navlinks')).transform === 'none');

    await page.locator(`#navlinks a[href="${href}"]`).click();
    await expect(page.locator('#navlinks')).not.toHaveClass(/open/);
    await page.waitForFunction(hash => window.location.hash === hash, href);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

    const state = await page.evaluate(inspectNavTarget, href);
    if (state.reason || state.obscured) failures.push({ viewport: 'mobile', href, ...state });
  }

  expect(failures).toEqual([]);
});

test('keeps keyboard focus clear of the sticky header', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');

  const focusableCount = await page.evaluate(() => (
    [...document.querySelectorAll('a[href],button,summary,[tabindex]:not([tabindex="-1"])')]
      .filter(element => element.getBoundingClientRect().width > 0 && element.getBoundingClientRect().height > 0)
      .length
  ));

  const failures = [];
  let visited = 0;

  // Tab forward, then backward: moving up scrolls a control in at the top,
  // where the sticky header can cover it; forward traversal enters at the bottom.
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let index = 0; index < focusableCount; index++) {
      await page.keyboard.press(key);
      const state = await page.evaluate(inspectFocusState);
      if (state?.end) break;
      visited++;
      if (state) failures.push({ element: await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80)), ...state });
    }
  }

  // Guard against a traversal that never reaches page content.
  expect(visited).toBeGreaterThan(20);
  expect(failures).toEqual([]);
});
