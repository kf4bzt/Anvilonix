import { test, expect } from '@playwright/test';

import {
  AXE,
  AXE_OPTIONS,
  collectAxeFindings,
  findClippedContent,
  findGradientBackings,
  inspectFocusState,
  inspectNavTarget,
  measureTargets,
} from './guards.mjs';

// These tests deliberately break one invariant at a time and require the same
// guard used by the positive suite to report it. A refactor that turns a guard
// into a no-op therefore fails here instead of passing silently.

async function addStyles(page, css) {
  await page.evaluate((rules) => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(rules);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  }, css);
}

test('axe guard rejects low-contrast text', async ({ page }) => {
  await page.goto('/');
  await addStyles(page, '.negative-contrast{color:#111!important;background:#000!important;font-size:16px!important;padding:8px}');
  await page.evaluate(() => {
    const paragraph = document.createElement('p');
    paragraph.className = 'negative-contrast';
    paragraph.textContent = 'Deliberately unreadable text';
    document.body.prepend(paragraph);
    window.scrollTo(0, 0);
  });
  await page.evaluate(AXE);

  const findings = await page.evaluate(collectAxeFindings, AXE_OPTIONS);
  const contrast = findings.find(finding => finding.id === 'color-contrast');
  expect(contrast).toBeDefined();
  expect(contrast.targets.some(target => String(target).includes('negative-contrast'))).toBe(true);
});

test('gradient guard rejects text over a gradient background', async ({ page }) => {
  await page.goto('/');
  await addStyles(page, '.negative-gradient{background-image:linear-gradient(#000,#222);color:#fff;padding:16px}');
  await page.evaluate(() => {
    const container = document.createElement('div');
    container.className = 'negative-gradient';
    const paragraph = document.createElement('p');
    paragraph.textContent = 'Text over a gradient';
    container.append(paragraph);
    document.body.append(container);
  });

  const findings = await page.evaluate(findGradientBackings);
  expect(findings.some(finding => (
    finding.element === 'div.negative-gradient' &&
    finding.text === 'Text over a gradient' &&
    finding.source === 'background'
  ))).toBe(true);
});

test('clipping guard rejects offscreen text and icon-only controls', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/');
  await addStyles(page, [
    '.negative-clipped-text{position:absolute;left:2000px;top:10px;white-space:nowrap}',
    '.negative-clipped-control{position:absolute;left:2000px;top:80px;width:40px;height:40px;padding:0;border:0}',
  ].join(''));
  await page.evaluate(() => {
    const paragraph = document.createElement('p');
    paragraph.className = 'negative-clipped-text';
    paragraph.textContent = 'Deliberately offscreen text';
    document.body.append(paragraph);

    const control = document.createElement('button');
    control.className = 'negative-clipped-control';
    control.setAttribute('aria-label', 'Deliberately offscreen control');
    document.body.append(control);
  });

  const result = await page.evaluate(findClippedContent);
  expect(result.clipped.some(finding => (
    finding.element === 'p.negative-clipped-text' && finding.reason === 'outside the viewport'
  ))).toBe(true);
  expect(result.clipped.some(finding => (
    finding.element === 'button.negative-clipped-control' && finding.reason === 'outside the viewport'
  ))).toBe(true);
});

test('gradient guard rejects text behind a ::before gradient layer', async ({ page }) => {
  await page.goto('/');
  await addStyles(page, [
    '.negative-pseudo-gradient{position:relative;padding:16px;background:#000;color:#fff}',
    '.negative-pseudo-gradient::before{content:"";position:absolute;inset:0;background-image:linear-gradient(#000,#222)}',
    '.negative-pseudo-gradient p{position:relative;margin:0}',
  ].join(''));
  await page.evaluate(() => {
    const container = document.createElement('div');
    container.className = 'negative-pseudo-gradient';
    const paragraph = document.createElement('p');
    paragraph.textContent = 'Text over a pseudo-element gradient';
    container.append(paragraph);
    document.body.append(container);
  });

  const findings = await page.evaluate(findGradientBackings);
  // The container paints only a solid colour, so this finding can only come
  // from inspecting the ::before layer.
  expect(findings).toContainEqual({
    element: 'div.negative-pseudo-gradient',
    text: 'Text over a pseudo-element gradient',
    source: '::before',
  });
});

test('clipping guard rejects text cut off by a vertically hidden box', async ({ page }) => {
  await page.goto('/');
  await addStyles(page, [
    '.negative-clipped-vert{height:12px;overflow:hidden;padding:0;margin:0}',
    '.negative-clipped-vert p{margin:60px 0 0;white-space:nowrap}',
  ].join(''));
  await page.evaluate(() => {
    const container = document.createElement('div');
    container.className = 'negative-clipped-vert';
    const paragraph = document.createElement('p');
    paragraph.className = 'negative-clipped-vert-text';
    paragraph.textContent = 'Deliberately cut off text';
    container.append(paragraph);
    document.body.prepend(container);
  });

  const result = await page.evaluate(findClippedContent);
  expect(result.clipped).toContainEqual({
    element: 'p.negative-clipped-vert-text',
    text: 'Deliberately cut off text',
    reason: 'clipped by div.negative-clipped-vert',
  });
});

test('target-size guard rejects a 10px control', async ({ page }) => {
  await page.goto('/');
  await addStyles(page, '.negative-target{width:10px;height:10px;padding:0;border:0}');
  await page.evaluate(() => {
    const control = document.createElement('button');
    control.className = 'negative-target';
    control.textContent = 'x';
    document.body.append(control);
  });

  const result = await page.evaluate(measureTargets);
  expect(result.undersized).toContainEqual({
    element: '<button class="negative-target">x</button>',
    width: 10,
    height: 10,
  });
});

test('focus guard rejects focus under a taller sticky header', async ({ page }) => {
  await page.goto('/');
  await addStyles(page, [
    'header.nav{min-height:160px!important}',
    '.negative-focus{position:fixed;top:5px;left:5px;z-index:1}',
  ].join(''));
  await page.evaluate(() => {
    const control = document.createElement('button');
    control.className = 'negative-focus';
    control.textContent = 'Deliberately covered';
    document.body.append(control);
    control.focus();
  });

  const state = await page.evaluate(inspectFocusState);
  expect(state).toMatchObject({ reason: 'focused element is under the sticky header' });
});

test('nav-heading guard rejects a heading under a taller sticky header', async ({ page }) => {
  await page.goto('/');
  await addStyles(page, [
    'header.nav{min-height:160px!important}',
    '.negative-nav{position:fixed;top:0;left:0;margin:0;padding:0}',
    '.negative-nav h2{margin:0}',
  ].join(''));
  await page.evaluate(() => {
    const section = document.createElement('section');
    section.id = 'negative-nav';
    section.className = 'negative-nav';
    section.setAttribute('aria-labelledby', 'negative-nav-heading');

    const heading = document.createElement('h2');
    heading.id = 'negative-nav-heading';
    heading.textContent = 'Deliberately obscured heading';
    section.append(heading);
    document.body.append(section);
  });

  const state = await page.evaluate(inspectNavTarget, '#negative-nav');
  expect(state).toMatchObject({
    heading: 'Deliberately obscured heading',
    obscured: true,
  });
  expect(state.top).toBeLessThan(state.headerBottom);
});
