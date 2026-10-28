// Command Palette — ⌘K / Ctrl+K global action launcher

import { appState } from './state.js';
import { $, escapeHtml, useBtn } from './core.js';
import { openCenter } from './fleet.js';
import { openLBEditor } from './loadBalancers.js';
import { openForwardEditor } from './forwards.js';
import { openResources } from './resources.js';

const actionRegistry = [];
let paletteOpen = false;
let selectedIndex = 0;
let filteredActions = [];
let query = '';

/**
 * Register actions from feature modules.
 * Each action: { id, label, icon?, category, keywords?, handler }
 */
export function registerCommand(action) {
  actionRegistry.push({
    id: action.id,
    label: action.label,
    icon: action.icon || '⚡',
    category: action.category || 'General',
    keywords: action.keywords || [],
    handler: action.handler,
  });
}

/** Fuzzy match score (0-1) */
function fuzzyScore(text, q) {
  if (!q) return 1;
  const t = text.toLowerCase();
  const qq = q.toLowerCase();
  let score = 0;
  let ti = 0;
  for (const ch of qq) {
    const idx = t.indexOf(ch, ti);
    if (idx === -1) return 0;
    score += 1 / (idx - ti + 1);
    ti = idx + 1;
  }
  return score / qq.length;
}

function filterActions(q) {
  query = q;
  if (!q) {
    filteredActions = [...actionRegistry].sort((a, b) => a.category.localeCompare(b.category) || a.label.localeCompare(b.label));
  } else {
    filteredActions = actionRegistry
      .map(a => {
        const haystack = `${a.label} ${a.category} ${a.keywords.join(' ')}`;
        const score = fuzzyScore(haystack, q);
        return score > 0 ? { ...a, score } : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.score - a.score);
  }
  selectedIndex = 0;
  render();
}

function render() {
  const list = $('#cmd-list');
  if (!list) return;
  list.innerHTML = filteredActions.map((a, i) => `
    <div class="cmd-item ${i === selectedIndex ? 'selected' : ''}" data-id="${a.id}" role="option" aria-selected="${i === selectedIndex}">
      <span class="cmd-icon">${a.icon}</span>
      <div class="cmd-content">
        <span class="cmd-label">${escapeHtml(a.label)}</span>
        <span class="cmd-category">${escapeHtml(a.category)}</span>
      </div>
      <kbd class="cmd-shortcut">⏎</kbd>
    </div>
  `).join('') || '<div class="cmd-empty">No actions match</div>';
}

function select(delta) {
  if (!filteredActions.length) return;
  selectedIndex = (selectedIndex + delta + filteredActions.length) % filteredActions.length;
  render();
  const el = $('#cmd-list .selected');
  el?.scrollIntoView({ block: 'nearest' });
}

function execute() {
  const action = filteredActions[selectedIndex];
  if (!action) return;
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
  // Let input handle typing
}

export function wireCommandPalette() {
  // Global ⌘K / Ctrl+K
  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      openCommandPalette();
    }
  });

  // Input filtering
  $('#cmd-input').addEventListener('input', e => filterActions(e.target.value));

  // Click to execute
  $('#cmd-list').addEventListener('click', e => {
    const item = e.target.closest('.cmd-item');
    if (!item) return;
    selectedIndex = Number(item.dataset.id) || 0; // fallback
    // Find actual index
    const idx = [...$('#cmd-list').children].indexOf(item);
    if (idx >= 0) { selectedIndex = idx; execute(); }
  });

  // Close on backdrop click
  $('#cmd-palette').addEventListener('click', e => {
    if (e.target === $('#cmd-palette')) close();
  });
}

/** Called by feature modules on load to register their actions */
export function registerDefaultCommands() {
  // Load Balancers
  registerCommand({
    id: 'lb:deploy',
    label: 'Deploy Load Balancer',
    icon: '🔷',
    category: 'Load Balancers',
    keywords: ['load balancer', 'lb', 'traefik', 'nginx', 'haproxy', 'caddy', 'deploy'],
    handler: () => openLBEditor('new'),
  });

  // Network Forwards
  registerCommand({
    id: 'forward:create',
    label: 'Create Port Forward',
    icon: '🔀',
    category: 'Network Forwards',
    keywords: ['forward', 'port forward', 'nat', 'network'],
    handler: () => openForwardEditor('new'),
  });

  // Resources
  registerCommand({
    id: 'network:create',
    label: 'Create Network',
    icon: '🌐',
    category: 'Resources',
    keywords: ['network', 'bridge', 'vlan', 'create'],
    handler: () => { openResources(); setTimeout(() => { appState.rtab = 'networks'; $('#rtab-networks')?.click(); }, 0); },
  });
  registerCommand({
    id: 'storage:create',
    label: 'Create Storage Pool',
    icon: '💾',
    category: 'Resources',
    keywords: ['storage', 'pool', 'dir', 'lvm', 'zfs', 'create'],
    handler: () => { openResources(); setTimeout(() => { appState.rtab = 'storage'; $('#rtab-storage')?.click(); }, 0); },
  });
  registerCommand({
    id: 'profile:create',
    label: 'Create Profile',
    icon: '👤',
    category: 'Resources',
    keywords: ['profile', 'instance profile', 'create'],
    handler: () => { openResources(); setTimeout(() => { appState.rtab = 'profiles'; $('#rtab-profiles')?.click(); }, 0); },
  });

  // Server switch
  registerCommand({
    id: 'server:switch',
    label: 'Switch Server',
    icon: '🖥️',
    category: 'General',
    keywords: ['server', 'switch', 'connect', 'host'],
    handler: () => { const sel = $('#server-select'); if (sel) sel.focus(); },
  });

  // Quick search (placeholder - would search instances/networks/etc)
  registerCommand({
    id: 'search:instances',
    label: 'Search Instances',
    icon: '🔍',
    category: 'Search',
    keywords: ['search', 'find', 'instance', 'container', 'vm'],
    handler: () => { alert('Search not yet implemented'); },
  });
}