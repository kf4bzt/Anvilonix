// Command Palette — ⌘K / Ctrl+K global action launcher

import { appState } from './state.js';
import { $, api, escapeHtml } from './core.js';
import { openCenter } from './fleet.js';
import { openLBEditor } from './loadBalancers.js';
import { openForwardEditor } from './forwards.js';
import { openResources } from './resources.js';

const actionRegistry = [];
const aliasMap = {};           // short alias → action id
const MAX_RECENT = 8;
let paletteOpen = false;
let selectedIndex = 0;
let filteredActions = [];
let query = '';
let recentActions = [];

// ─── Persistence ───
function loadRecent() {
  try {
    recentActions = JSON.parse(localStorage.getItem('cmd:recent') || '[]');
  } catch { recentActions = []; }
}
function saveRecent(id) {
  recentActions = [id, ...recentActions.filter(x => x !== id)].slice(0, MAX_RECENT);
  localStorage.setItem('cmd:recent', JSON.stringify(recentActions));
}
function recordUsage(id) { saveRecent(id); }

// ─── Registration ───
/**
 * Register an action.
 * Each action: { id, label, icon?, category, keywords?, aliases?, handler, searchable? }
 * - aliases: short strings like 'lb', 'net', 'fw' for power users
 * - searchable: if true, appears in global search results
 */
export function registerCommand(action) {
  const a = {
    id: action.id,
    label: action.label,
    icon: action.icon || '⚡',
    category: action.category || 'General',
    keywords: action.keywords || [],
    aliases: action.aliases || [],
    handler: action.handler,
    searchable: action.searchable !== false,
  };
  actionRegistry.push(a);
  a.aliases.forEach(alias => { aliasMap[alias] = a.id; });
}

// ─── Fuzzy scoring ───
function fuzzyScore(text, q) {
  if (!q) return 1;
  const t = text.toLowerCase();
  const qq = q.toLowerCase();
  let score = 0, ti = 0;
  for (const ch of qq) {
    const idx = t.indexOf(ch, ti);
    if (idx === -1) return 0;
    score += 1 / (idx - ti + 1);
    ti = idx + 1;
  }
  return score / qq.length;
}

// ─── Global search (instances, networks, LBs, forwards) ───
async function searchResources(q) {
  if (!appState.currentServer) return [];
  const results = [];
  try {
    const [instances, networks, lbs, forwards] = await Promise.all([
      api('GET', `/api/servers/${appState.currentServer}/instances`),
      api('GET', `/api/servers/${appState.currentServer}/networks`),
      api('GET', `/api/servers/${appState.currentServer}/loadbalancers`),
      api('GET', `/api/servers/${appState.currentServer}/forwards`),
    ]);

    const qq = q.toLowerCase();
    instances.forEach(i => {
      if (i.name.toLowerCase().includes(qq) || (i.description?.toLowerCase().includes(qq))) {
        results.push({ type: 'instance', id: i.name, label: i.name, sub: `${i.type} · ${i.status}`, icon: i.type === 'container' ? '📦' : '🖥️', handler: () => openCenter('instances') });
      }
    });
    networks.forEach(n => {
      if (n.name.toLowerCase().includes(qq)) {
        results.push({ type: 'network', id: n.name, label: n.name, sub: `${n.type} · ${n.managed ? 'managed' : 'unmanaged'}`, icon: '🌐', handler: () => openCenter('networks') });
      }
    });
    lbs.forEach(l => {
      if (l.name.toLowerCase().includes(qq)) {
        results.push({ type: 'lb', id: l.name, label: l.name, sub: `${l.templateId} · ${l.network}`, icon: '🔷', handler: () => openCenter('loadbalancers') });
      }
    });
    forwards.forEach(f => {
      if (f.name.toLowerCase().includes(qq) || String(f.listenPort).includes(qq)) {
        results.push({ type: 'forward', id: f.name, label: f.name, sub: `${f.listenPort}→${f.targetPort} (${f.protocol})`, icon: '🔀', handler: () => openCenter('forwards') });
      }
    });
  } catch (e) { console.warn('Global search failed:', e); }
  return results.slice(0, 10);
}

// ─── Filtering & rendering ───
async function filterActions(q) {
  query = q;
  loadRecent();

  if (!q) {
    // Show recent actions first, then all sorted by category
    const recent = recentActions.map(id => actionRegistry.find(a => a.id === id)).filter(Boolean);
    const others = actionRegistry.filter(a => !recentActions.includes(a.id));
    filteredActions = [
      ...recent.map(a => ({ ...a, _recent: true })),
      ...others.sort((a, b) => a.category.localeCompare(b.category) || a.label.localeCompare(b.label)),
    ];
  } else {
    const qq = q.toLowerCase().trim();
    // 1. Exact alias match → jump straight to that action
    if (aliasMap[qq]) {
      const a = actionRegistry.find(x => x.id === aliasMap[qq]);
      if (a) { filteredActions = [{ ...a, _alias: true }]; render(); return; }
    }
    // 2. Fuzzy match registered actions
    const actionResults = actionRegistry
      .map(a => {
        const haystack = `${a.label} ${a.category} ${a.keywords.join(' ')} ${a.aliases.join(' ')}`;
        const score = fuzzyScore(haystack, qq);
        return score > 0 ? { ...a, score } : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
    // 3. Global resource search (if query looks like a name, not a command)
    const isCommandLike = /^(create|deploy|add|new|switch|search|show|list|open)/.test(qq);
    let resourceResults = [];
    if (!isCommandLike && qq.length >= 2) {
      resourceResults = await searchResources(qq);
    }
    filteredActions = [
      ...actionResults,
      ...resourceResults.map((r, i) => ({ ...r, id: `resource:${r.type}:${r.id}`, _resource: true, score: 0.5 - i * 0.01 })),
    ];
  }
  selectedIndex = 0;
  render();
}

function render() {
  const list = $('#cmd-list');
  if (!list) return;
  if (!filteredActions.length) {
    list.innerHTML = `
      <div class="cmd-empty">
        <div class="cmd-hint">No matches</div>
        <div class="cmd-hints">
          <kbd>⌘K</kbd> <span>open palette</span>
          <kbd>↑↓</kbd> <span>navigate</span>
          <kbd>⏎</kbd> <span>execute</span>
          <kbd>Esc</kbd> <span>close</span>
        </div>
      </div>`;
    return;
  }
  list.innerHTML = filteredActions.map((a, i) => {
    const badge = a._recent ? '<span class="cmd-badge recent">Recent</span>' :
                  a._alias ? '<span class="cmd-badge alias">Alias</span>' :
                  a._resource ? '<span class="cmd-badge resource">Resource</span>' : '';
    const shortcut = a.aliases?.[0] ? `<kbd class="cmd-alias">${a.aliases[0]}</kbd>` : '<kbd class="cmd-shortcut">⏎</kbd>';
    return `
      <div class="cmd-item ${i === selectedIndex ? 'selected' : ''}" data-id="${a.id}" role="option" aria-selected="${i === selectedIndex}">
        <span class="cmd-icon">${a.icon}</span>
        <div class="cmd-content">
          <span class="cmd-label">${escapeHtml(a.label)}</span>
          <span class="cmd-category">${escapeHtml(a.category)}${badge}</span>
        </div>
        ${shortcut}
      </div>`;
  }).join('');
}

function select(delta) {
  if (!filteredActions.length) return;
  selectedIndex = (selectedIndex + delta + filteredActions.length) % filteredActions.length;
  render();
  $('#cmd-list .selected')?.scrollIntoView({ block: 'nearest' });
}

function execute() {
  const action = filteredActions[selectedIndex];
  if (!action) return;
  recordUsage(action.id);
  close();
  try { action.handler(); } catch (e) { console.error('Command error:', e); }
}

export function openCommandPalette() {
  if (paletteOpen) return;
  paletteOpen = true;
  selectedIndex = 0;
  filterActions('');
  $('#cmd-input').value = '';
  $('#cmd-input').focus();
  $('#cmd-palette').showModal();
  document.addEventListener('keydown', onKeyDown);
}

function close() {
  if (!paletteOpen) return;
  paletteOpen = false;
  $('#cmd-palette').close();
  document.removeEventListener('keydown', onKeyDown);
}

function onKeyDown(e) {
  if (e.key === 'Escape') { close(); return; }
  if (e.key === 'ArrowDown') { e.preventDefault(); select(1); return; }
  if (e.key === 'ArrowUp') { e.preventDefault(); select(-1); return; }
  if (e.key === 'Enter') { e.preventDefault(); execute(); return; }
}

export function wireCommandPalette() {
  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openCommandPalette();
    }
  });
  $('#cmd-input').addEventListener('input', e => filterActions(e.target.value));
  $('#cmd-list').addEventListener('click', e => {
    const item = e.target.closest('.cmd-item');
    if (!item) return;
    const idx = [...$('#cmd-list').children].indexOf(item);
    if (idx >= 0) { selectedIndex = idx; execute(); }
  });
  $('#cmd-palette').addEventListener('click', e => {
    if (e.target === $('#cmd-palette')) close();
  });
}

/** Built-in commands with aliases */
export function registerDefaultCommands() {
  registerCommand({
    id: 'lb:deploy', label: 'Deploy Load Balancer', icon: '🔷', category: 'Load Balancers',
    aliases: ['lb', 'deploy lb'],
    keywords: ['load balancer', 'lb', 'traefik', 'nginx', 'haproxy', 'caddy', 'deploy'],
    handler: () => openLBEditor('new'),
  });
  registerCommand({
    id: 'forward:create', label: 'Create Port Forward', icon: '🔀', category: 'Network Forwards',
    aliases: ['fw', 'forward', 'port forward'],
    keywords: ['forward', 'port forward', 'nat', 'network'],
    handler: () => openForwardEditor('new'),
  });
  registerCommand({
    id: 'network:create', label: 'Create Network', icon: '🌐', category: 'Resources',
    aliases: ['net', 'network', 'bridge'],
    keywords: ['network', 'bridge', 'vlan', 'create'],
    handler: () => { openResources(); setTimeout(() => { appState.rtab = 'networks'; $('#rtab-networks')?.click(); }, 0); },
  });
  registerCommand({
    id: 'storage:create', label: 'Create Storage Pool', icon: '💾', category: 'Resources',
    aliases: ['storage', 'pool', 'sp'],
    keywords: ['storage', 'pool', 'dir', 'lvm', 'zfs', 'create'],
    handler: () => { openResources(); setTimeout(() => { appState.rtab = 'storage'; $('#rtab-storage')?.click(); }, 0); },
  });
  registerCommand({
    id: 'profile:create', label: 'Create Profile', icon: '👤', category: 'Resources',
    aliases: ['profile', 'prof'],
    keywords: ['profile', 'instance profile', 'create'],
    handler: () => { openResources(); setTimeout(() => { appState.rtab = 'profiles'; $('#rtab-profiles')?.click(); }, 0); },
  });
  registerCommand({
    id: 'server:switch', label: 'Switch Server', icon: '🖥️', category: 'General',
    aliases: ['server', 'host', 'env'],
    keywords: ['server', 'switch', 'connect', 'host'],
    handler: () => { const sel = $('#server-select'); if (sel) sel.focus(); },
  });
  registerCommand({
    id: 'instance:create', label: 'Create Instance', icon: '📦', category: 'Instances',
    aliases: ['instance', 'vm', 'container', 'new instance'],
    keywords: ['instance', 'container', 'vm', 'create', 'deploy'],
    handler: () => openCenter('instances'),
  });
  registerCommand({
    id: 'search:global', label: 'Search Everything', icon: '🔍', category: 'Search',
    aliases: ['search', 'find'],
    keywords: ['search', 'find', 'instance', 'network', 'lb', 'forward'],
    handler: () => {}, // actual search happens in filterActions
    searchable: false,
  });
}