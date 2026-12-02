import { test, expect } from '@playwright/test';

// Sections start hidden until IntersectionObserver marks them revealed;
// screenshots must show the final state even below the fold. Motion is handled
// by the screenshot assertion (animations: 'disabled'), and reduced motion makes
// the counters jump to their final value; wait for the facts to land anyway.
async function settle(page) {
  await page.evaluate(async () => {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      'html{scroll-behavior:auto!important}' +
      '.js .reveal{opacity:1!important;transform:none!important}',
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];

    await document.fonts.ready;
    const counts = [...document.querySelectorAll('[data-count]')];
    const deadline = performance.now() + 3000;
    while (
      counts.some(node => node.textContent.trim() !== `${node.dataset.count}${node.dataset.suffix ?? ''}`) &&
      performance.now() < deadline
    ) {
      await new Promise(resolve => requestAnimationFrame(resolve));
    }
    window.scrollTo(0, 0);
  });
}

test('hero visual baseline', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  await settle(page);

  await expect(page.locator('.hero')).toHaveScreenshot('hero.png');
});

test('suite tabs visual baseline', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/');
  await settle(page);

  // Capture a viewport slice rather than the whole (taller) section, which
  // would stitch the sticky header into the middle of the image.
  await page.evaluate(() => {
    const section = document.querySelector('#suite');
    window.scrollTo(0, section.getBoundingClientRect().top + window.scrollY - 80);
  });
  await expect(page).toHaveScreenshot('tabs.png');
});

test('mobile layout visual baseline', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await settle(page);

  await expect(page).toHaveScreenshot('mobile.png');
});
