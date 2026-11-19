// Command palette (Ctrl+K / Cmd+K): jump to a page, an instance or an action by typing.
// The workspace supplies the commands; this module only matches, lists and runs them.
// A command is {id, label, group, hint?, icon?, keywords?, run()}.
import {icon} from './icons.js';

const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));

// Every query word must appear in order within the text. Earlier, word-start and
// contiguous matches score higher; 0 means no match.
export function score(query, text) {
  const t = String(text).toLowerCase();
  let total = 0;
  for (const word of String(query).toLowerCase().split(/\s+/).filter(Boolean)) {
    let pos = -1, last = -2, s = 0, pieces = 0;
    for (const ch of word) {
      pos = t.indexOf(ch, pos + 1);
      if (pos < 0) return 0;
      if (pos !== last + 1) pieces++;
      s += 1 + (pos === last + 1 ? 2 : 0) + (pos === 0 || /[\s/·:-]/.test(t[pos - 1]) ? 3 : 0);
      last = pos;
    }
    // Letters scattered across the text are not a match: a word must appear whole or in
    // at most two pieces ("nextcl", "rest" match; "restart" in "PostgreSQL Database" does not).
    if (pieces > 2 && !t.includes(word)) return 0;
    if (t.includes(word)) s += 5 + (t.startsWith(word) ? 5 : 0);
    total += s;
  }
  return total;
}

export function rank(commands, query, limit = 40) {
  if (!query.trim()) return commands.filter((c) => c.suggested).slice(0, limit);
  const ranked = commands
    .map((c, n) => ({c, n, s: score(query, `${c.label} ${c.keywords || ''}`)}))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s || a.n - b.n)
    .slice(0, limit)
    .map((x) => x.c);
  // One block per group, groups in order of their best match, best first within each.
  const order = [...new Set(ranked.map((c) => c.group))];
  return order.flatMap((g) => ranked.filter((c) => c.group === g));
}

export function createCommandPalette({getCommands}) {
  let dialog, input, list, items = [], active = 0;
  function build() {
    dialog = document.createElement('dialog');
    dialog.id = 'command-palette';
    dialog.setAttribute('aria-label', 'Command palette');
    dialog.innerHTML = `<div class="palette-search">${icon('search')}<input type="text" role="combobox" aria-expanded="true" aria-controls="palette-list" aria-autocomplete="list" placeholder="Type a page, an instance or an action…" autocomplete="off" spellcheck="false"><kbd>Esc</kbd></div><ul id="palette-list" role="listbox"></ul><p class="palette-foot"><span><kbd>↑</kbd><kbd>↓</kbd> move</span><span><kbd>Enter</kbd> run</span><span><kbd>Esc</kbd> close</span></p>`;
    document.body.append(dialog);
    input = dialog.querySelector('input');
    list = dialog.querySelector('ul');
    input.addEventListener('input', () => { active = 0; render(); });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        if (items.length) active = (active + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length;
        render(false);
      } else if (e.key === 'Enter') {
        e.preventDefault();
        run(items[active]);
      }
    });
    list.addEventListener('click', (e) => {
      const li = e.target.closest('[data-index]');
      if (li) run(items[Number(li.dataset.index)]);
    });
    dialog.addEventListener('click', (e) => { if (e.target === dialog) close(); });
  }
  function render(rebuild = true) {
    if (rebuild) items = rank(getCommands(), input.value);
    if (!items.length) {
      list.innerHTML = `<li class="palette-empty">${input.value.trim() ? 'Nothing matches. Try a page, an instance name or an action such as "restart".' : 'Start typing.'}</li>`;
      input.removeAttribute('aria-activedescendant');
      return;
    }
    let group = '';
    list.innerHTML = items.map((c, n) => {
      const heading = c.group !== group ? `<li class="palette-group" role="presentation">${esc((group = c.group))}</li>` : '';
      return `${heading}<li id="palette-item-${n}" role="option" data-index="${n}" aria-selected="${n === active}" class="${n === active ? 'active' : ''}">${icon(c.icon || 'command')}<span class="palette-label">${esc(c.label)}</span>${c.hint ? `<small>${esc(c.hint)}</small>` : ''}</li>`;
    }).join('');
    input.setAttribute('aria-activedescendant', `palette-item-${active}`);
    list.querySelector('[aria-selected="true"]')?.scrollIntoView({block: 'nearest'});
  }
  function run(c) {
    if (!c) return;
    close();
    // After the dialog closes, so a command that opens another dialog gets focus.
    setTimeout(() => c.run(), 0);
  }
  function open() {
    if (!dialog) build();
    if (dialog.open) return;
    input.value = '';
    active = 0;
    render();
    dialog.showModal();
    input.focus();
  }
  function close() { if (dialog?.open) dialog.close(); }
  return {open, close, toggle: () => (dialog?.open ? close() : open()), isOpen: () => !!dialog?.open};
}

