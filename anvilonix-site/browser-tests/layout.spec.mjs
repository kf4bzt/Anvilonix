import { test, expect } from '@playwright/test';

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

// Runs in the page. Reports rendered text, controls and images whose box leaves
// the horizontal viewport or is cut off by an ancestor's hidden overflow. Content
// inside a horizontal scroller (the comparison table) is reachable and exempt.
function findClippedContent() {
  const describe = element => {
    const classes = [...element.classList].map(name => `.${name}`).join('');
    return `${element.tagName.toLowerCase()}${element.id ? `#${element.id}` : ''}${classes}`;
  };
  const rendered = element => {
    for (let current = element; current && current !== document.documentElement; current = current.parentElement) {
      const style = getComputedStyle(current);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
      // Closed <details> content has a zero-size box even though its text
      // ranges still report positions.
      const box = current.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) return false;
    }
    return true;
  };
  const scrollsHorizontally = element => {
    for (let current = element; current; current = current.parentElement) {
      if (['auto', 'scroll'].includes(getComputedStyle(current).overflowX)) return true;
    }
    return false;
  };
  const skip = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE']);
  const failures = new Map();
  let checkedText = 0;
  let checkedElements = 0;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);

  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue.trim();
    const element = node.parentElement;
    if (!text || !element || skip.has(element.tagName)) continue;
    // FAQ answers stay laid out while their <details> is closed, but are clipped.
    if (element.closest('details:not([open])')) continue;
    if (element.closest('.skip') || !rendered(element)) continue;
    checkedText++;

    const exemptFromWidth = scrollsHorizontally(element);
    const range = document.createRange();
    range.selectNodeContents(node);

    for (const rect of range.getClientRects()) {
      if (rect.width === 0 || rect.height === 0) continue;

      let reason = null;
      if (!exemptFromWidth && (rect.left < -1 || rect.right > window.innerWidth + 1)) {
        reason = 'outside the viewport';
      }

      for (let current = element; !reason && current && current !== document.documentElement; current = current.parentElement) {
        const style = getComputedStyle(current);
        const box = current.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) continue;
        if (!exemptFromWidth && ['hidden', 'clip'].includes(style.overflowX) && (rect.left < box.left - 1 || rect.right > box.right + 1)) {
          reason = `clipped by ${describe(current)}`;
        }
        if (['hidden', 'clip'].includes(style.overflowY) && (rect.top < box.top - 1 || rect.bottom > box.bottom + 1)) {
          reason = `clipped by ${describe(current)}`;
        }
      }

      if (reason) {
        failures.set(`${describe(element)}|${reason}|${text.slice(0, 40)}`, {
          element: describe(element),
          text: text.slice(0, 60),
          reason,
        });
      }
    }
  }
  // Interactive controls and images, including icon-only SVGs, must also stay
  // inside the viewport; text checks alone would miss them.
  const controls = document.querySelectorAll(
    'a[href],button,summary,input,select,textarea,[role="tab"],[role="button"],img,svg',
  );
  for (const element of controls) {
    if (element.closest('.skip') || element.closest('details:not([open])') || !rendered(element)) continue;
    const rect = element.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) continue;
    checkedElements++;

    const exemptFromWidth = scrollsHorizontally(element);
    let reason = null;
    if (!exemptFromWidth && (rect.left < -1 || rect.right > window.innerWidth + 1)) {
      reason = 'outside the viewport';
    }

    for (let current = element; !reason && current && current !== document.documentElement; current = current.parentElement) {
      const style = getComputedStyle(current);
      const box = current.getBoundingClientRect();
      if (box.width === 0 || box.height === 0) continue;
      if (!exemptFromWidth && ['hidden', 'clip'].includes(style.overflowX) && (rect.left < box.left - 1 || rect.right > box.right + 1)) {
        reason = `clipped by ${describe(current)}`;
      }
      if (['hidden', 'clip'].includes(style.overflowY) && (rect.top < box.top - 1 || rect.bottom > box.bottom + 1)) {
        reason = `clipped by ${describe(current)}`;
      }
    }

    if (reason) {
      failures.set(`${describe(element)}|${reason}|control`, {
        element: describe(element),
        text: element.outerHTML.slice(0, 60),
        reason,
      });
    }
  }

  return { clipped: [...failures.values()], checkedText, checkedElements };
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
  const measureTargets = () => page.evaluate(() => {
    const measured = [...document.querySelectorAll('a[href],button,summary,[role="tab"]')]
      .filter(element => !element.classList.contains('skip') && !element.closest('p'))
      .map(element => ({ element, rect: element.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width > 0 && rect.height > 0);
    return {
      measured: measured.length,
      undersized: measured
        .filter(({ rect }) => rect.width < 24 || rect.height < 24)
        .map(({ element, rect }) => ({
          element: element.outerHTML.slice(0, 80),
          width: Math.round(rect.width),
          height: Math.round(rect.height),
        })),
    };
  });

  for (const viewport of [{ width: 1280, height: 900 }, { width: 390, height: 844 }]) {
    await page.setViewportSize(viewport);
    await page.goto('/');
    const result = await measureTargets();
    expect(result.measured, JSON.stringify(viewport)).toBeGreaterThan(20);
    expect(result.undersized, JSON.stringify(viewport)).toEqual([]);
  }
});

test('keeps in-page nav targets clear of the sticky header', async ({ page }) => {
  const inspectTarget = href => page.evaluate(hash => {
    const target = document.querySelector(hash);
    if (!target) return { reason: 'target is missing' };

    const labelledBy = target.getAttribute('aria-labelledby');
    const heading = (labelledBy && document.getElementById(labelledBy)) || target.querySelector('h1,h2,h3') || target;
    const rect = heading.getBoundingClientRect();
    const header = document.querySelector('header.nav').getBoundingClientRect();
    return {
      heading: heading.textContent.trim().slice(0, 60),
      top: Math.round(rect.top),
      headerBottom: Math.round(header.bottom),
      obscured: rect.top < header.bottom - 1,
    };
  }, href);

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

    const state = await inspectTarget(href);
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

    const state = await inspectTarget(href);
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
  const inspectFocus = () => page.evaluate(() => {
    const element = document.activeElement;
    // Tab past the last control hands focus back to the document/browser.
    if (!element || element === document.body) return { end: true };
    if (element.classList.contains('skip')) return null;

    const rect = element.getBoundingClientRect();
    const header = document.querySelector('header.nav').getBoundingClientRect();
    const insideHeader = Boolean(element.closest('header.nav'));
    const style = getComputedStyle(element);
    if (style.visibility === 'hidden' || style.display === 'none') return { reason: 'focused element is hidden' };
    if (rect.bottom <= 0 || rect.top >= window.innerHeight) return { reason: 'focused element is outside the viewport' };
    if (!insideHeader && rect.top < header.bottom - 1 && rect.bottom > header.top + 1) {
      return { reason: 'focused element is under the sticky header', top: Math.round(rect.top), headerBottom: Math.round(header.bottom) };
    }
    return null;
  });

  // Tab forward, then backward: moving up scrolls a control in at the top,
  // where the sticky header can cover it; forward traversal enters at the bottom.
  for (const key of ['Tab', 'Shift+Tab']) {
    for (let index = 0; index < focusableCount; index++) {
      await page.keyboard.press(key);
      const state = await inspectFocus();
      if (state?.end) break;
      visited++;
      if (state) failures.push({ element: await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 80)), ...state });
    }
  }

  // Guard against a traversal that never reaches page content.
  expect(visited).toBeGreaterThan(20);
  expect(failures).toEqual([]);
});
