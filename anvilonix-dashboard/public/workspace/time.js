// Readable dates. Any raw ISO timestamp shown in the page ("2026-11-19T18:40:21.582Z") is
// replaced by a relative time ("5 min ago"), with the full local date on hover. Code, logs,
// form fields and review dialogs (#workflow-dialog, where exact values are confirmed) are
// left alone. Relative times refresh every minute.
const ISO = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})\b/g;
const HAS_ISO = new RegExp(ISO.source);
const SKIP = new Set(['CODE', 'PRE', 'TEXTAREA', 'INPUT', 'SCRIPT', 'STYLE', 'TIME', 'KBD', 'OPTION', 'SELECT']);

export function relative(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const s = Math.round((now - t) / 1000), a = Math.abs(s), future = s < 0;
  const say = (n, unit) => (future ? `in ${n} ${unit}` : `${n} ${unit} ago`);
  if (a < 45) return future ? 'in a moment' : 'just now';
  if (a < 3600) return say(Math.round(a / 60), 'min');
  if (a < 86400) return say(Math.round(a / 3600), Math.round(a / 3600) === 1 ? 'hour' : 'hours');
  if (a < 7 * 86400) return say(Math.round(a / 86400), Math.round(a / 86400) === 1 ? 'day' : 'days');
  return new Date(t).toLocaleDateString(undefined, {year: 'numeric', month: 'short', day: 'numeric'});
}
export const fullDate = (iso) => new Date(Date.parse(iso)).toLocaleString();

function skipped(node) {
  for (let el = node.parentElement; el; el = el.parentElement) {
    if (SKIP.has(el.tagName) || el.isContentEditable || el.classList?.contains('log-output') || el.closest?.('[data-raw-time],#workflow-dialog')) return true;
  }
  return false;
}

// Replace ISO timestamps in text nodes under root with <time> elements.
export function humanizeTimes(root) {
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (n) => (HAS_ISO.test(n.nodeValue) && !skipped(n) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT),
  });
  const nodes = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) nodes.push(n);
  for (const n of nodes) {
    ISO.lastIndex = 0;
    const text = n.nodeValue, frag = document.createDocumentFragment();
    let last = 0;
    for (const m of text.matchAll(ISO)) {
      if (!Number.isFinite(Date.parse(m[0]))) continue;
      frag.append(text.slice(last, m.index));
      const t = document.createElement('time');
      t.dateTime = m[0];
      t.className = 'relative-time';
      t.title = fullDate(m[0]);
      t.textContent = relative(m[0]);
      frag.append(t);
      last = m.index + m[0].length;
    }
    frag.append(text.slice(last));
    n.replaceWith(frag);
  }
  ISO.lastIndex = 0;
}

// Watch the page: new content is humanized once per frame; relative times tick each minute.
export function watchTimes(root = document.body) {
  let queued = false;
  const run = () => { queued = false; humanizeTimes(root); };
  new MutationObserver(() => { if (!queued) { queued = true; requestAnimationFrame(run); } })
    .observe(root, {childList: true, subtree: true, characterData: true});
  setInterval(() => root.querySelectorAll('time.relative-time').forEach((t) => { t.textContent = relative(t.dateTime); }), 60000);
  run();
}
