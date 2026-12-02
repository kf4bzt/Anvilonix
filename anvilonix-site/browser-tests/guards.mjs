import { readFileSync } from 'node:fs';

// Injected through CDP so the strict CSP stays untouched (the policy test proves
// an inline <script> element would be blocked).
export const AXE = readFileSync(new URL('../node_modules/axe-core/axe.min.js', import.meta.url), 'utf8');

export const AXE_OPTIONS = {
  runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
  resultTypes: ['violations', 'incomplete'],
};

export async function collectAxeFindings(options) {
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
}

// Text is measured against a gradient only if none of its ancestors (or their
// decorative pseudo-elements) paint one behind it.
export function findGradientBackings() {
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
}

// Reports rendered text, controls and images whose box leaves the horizontal
// viewport or is cut off by an ancestor's hidden overflow. Content inside a
// horizontal scroller (the comparison table) is reachable and exempt.
export function findClippedContent() {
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

export function measureTargets() {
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
}

export function inspectFocusState() {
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
}

export function inspectNavTarget(hash) {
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
}
