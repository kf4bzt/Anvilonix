import { test, expect } from '@playwright/test';

// Horizontal overflow is the common failure for all of these: body has
// overflow-x:hidden, so a clipped layout would otherwise pass unnoticed.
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

test('reflows at 320px without horizontal scrolling', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 800 });
  await page.goto('/');

  await expectNoHorizontalOverflow(page);
  await expect(page.locator('#hero-title')).toBeVisible();
});

test('survives 200% zoom without horizontal scrolling', async ({ page }) => {
  // Browser zoom halves the CSS viewport, so 640px is 200% of 1280px.
  await page.setViewportSize({ width: 640, height: 900 });
  await page.goto('/');

  await expectNoHorizontalOverflow(page);
  await expect(page.locator('#hero-title')).toBeVisible();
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

  await expectNoHorizontalOverflow(page);
  await expect(page.locator('#hero-title')).toBeVisible();
});

test('keeps interactive targets at least 24px', async ({ page }) => {
  await page.goto('/');

  // Inline links inside prose are the WCAG 2.5.8 exception; standalone
  // controls in navigation, tabs, cards and the footer are not.
  const undersized = await page.evaluate(() => (
    [...document.querySelectorAll('a[href],button,summary,[role="tab"]')]
      .filter(element => !element.classList.contains('skip') && !element.closest('p'))
      .map(element => ({ element, rect: element.getBoundingClientRect() }))
      .filter(({ rect }) => rect.width > 0 && rect.height > 0)
      .filter(({ rect }) => rect.width < 24 || rect.height < 24)
      .map(({ element, rect }) => ({
        element: element.outerHTML.slice(0, 80),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
      }))
  ));

  expect(undersized).toEqual([]);
});

test('keeps keyboard focus clear of the sticky header', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');

  const obscured = await page.evaluate(async () => {
    const header = document.querySelector('header.nav');
    const focusable = [...document.querySelectorAll('a[href],button,summary,[tabindex]:not([tabindex="-1"])')]
      .filter(element => !element.closest('header.nav') && !element.classList.contains('skip'))
      .filter(element => {
        const rect = element.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      });

    const failures = [];
    for (const element of focusable) {
      element.focus();
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));

      const rect = element.getBoundingClientRect();
      const headerRect = header.getBoundingClientRect();
      if (rect.top < headerRect.bottom && rect.bottom > headerRect.top) {
        failures.push({
          element: element.outerHTML.slice(0, 80),
          top: Math.round(rect.top),
          headerBottom: Math.round(headerRect.bottom),
        });
      }
    }
    return failures;
  });

  expect(obscured).toEqual([]);
});
