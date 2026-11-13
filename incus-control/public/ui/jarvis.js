import { $, escapeHtml, storageGet, storageSet } from './core.js';
import { showDashboard } from './nav.js';

// Jarvis conversation history persists across a page reload via localStorage — without
// this, closing/refreshing the tab silently dropped the whole conversation (including
// any pendingAction still awaiting Approve/Reject) with no warning. A stale pendingAction
// restored after its 5-minute ticket TTL needs no special handling here: clicking Approve
// on it just hits the existing "this proposal has expired" path, same as if the tab had
// stayed open the whole time.
const JARVIS_MESSAGES_STORAGE_KEY = 'incus-control.jarvis.messages';
function loadJarvisMessages() {
  try {
    const raw = storageGet(JARVIS_MESSAGES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((m) => {
      if (!m || typeof m !== 'object') return false;
      if (m.role !== 'user' && m.role !== 'assistant' && m.role !== 'system') return false;
      if (m.content !== undefined && typeof m.content !== 'string') return false;
      // Drop a dangling in-progress placeholder: sendJarvisMessage() pushes an empty-content
      // assistant bubble before the first token arrives, then fills it in as the stream
      // progresses. If the tab was closed/reloaded mid-stream, that empty placeholder is
      // whatever last got persisted — with no way to resume it, and no pendingAction to show
      // for it either, it's just clutter (and would reach a provider as an empty assistant
      // turn on the next request, which some providers reject outright).
      if (m.role === 'assistant' && !m.content && !m.pendingAction) return false;
      return true;
    });
  } catch { return []; }
}
export let jarvisMessages = loadJarvisMessages();
function renderJarvisActionCard(m) {
  const pa = m.pendingAction;
  if (!pa) return '';
  const rollbackLine = pa.rollback ? `<p class="jarvis-action-rollback">${escapeHtml(pa.rollback)}</p>` : '';
  if (pa.resolved === 'approved') return `<div class="jarvis-action-card jarvis-action-resolved">✓ Done: ${escapeHtml(pa.description)}${rollbackLine}</div>`;
  if (pa.resolved === 'rejected') return `<div class="jarvis-action-card jarvis-action-resolved">Declined: ${escapeHtml(pa.description)}</div>`;
  if (pa.resolved === 'expired') return `<div class="jarvis-action-card jarvis-action-resolved">This proposal expired: ${escapeHtml(pa.description)}</div>`;
  if (pa.resolved && pa.resolved.startsWith('error:')) return `<div class="jarvis-action-card jarvis-action-resolved">Failed: ${escapeHtml(pa.description)} (${escapeHtml(pa.resolved.slice(6))})</div>`;
  return `<div class="jarvis-action-card"><strong class="jarvis-action-heading">Recommended Action</strong><p>${escapeHtml(pa.description)}</p>${rollbackLine}<div class="jarvis-action-buttons"><button class="primary" type="button" data-action-approve="${escapeHtml(pa.id)}">Approve</button><button class="ghost" type="button" data-action-reject="${escapeHtml(pa.id)}">Reject</button><button class="ghost" type="button" data-action-explain="${escapeHtml(pa.id)}">Explain</button></div></div>`;
}
// A message carrying `retryText` is a failed/interrupted turn the human can safely
// re-ask verbatim — see sendJarvisMessage()'s catch block for when this gets set.
function renderJarvisRetryButton(m) {
  if (!m.retryText) return '';
  return `<div class="jarvis-action-buttons"><button class="ghost" type="button" data-jarvis-retry="${escapeHtml(m.retryText)}">Retry</button></div>`;
}
// Minimal, safe markdown rendering for Jarvis replies. Escapes all text FIRST
// via the existing escapeHtml(), then converts a small subset of markdown
// (paragraphs, bold, inline code, bullet lists, pipe tables — the only
// formatting Jarvis's system prompt asks it to use) into HTML by matching
// against the already-escaped string. This never re-opens a path for raw
// HTML/script content to reach the page — none of HTML-escaping's output
// entities collide with the markdown syntax characters matched below.
function renderJarvisMarkdown(text) {
  const escaped = escapeHtml(text);
  const inline = (s) => s
    .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replace(/`([^`]+?)`/g, '<code>$1</code>');
  const lines = escaped.split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    if (/^\s*$/.test(lines[i])) { i += 1; continue; }
    // Fenced code block: a ``` line (optionally with a language tag), consumed verbatim
    // — no inline() bold/code interpretation — up to a matching closing ``` line. If the
    // closing fence hasn't streamed in yet, take everything through the end of input;
    // either way `i` always advances past the opening line first, so an unterminated
    // fence still can't stall the outer loop the way an unmatched table row once did.
    if (/^\s*```\S*\s*$/.test(lines[i])) {
      i += 1;
      const codeLines = [];
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) { codeLines.push(lines[i]); i += 1; }
      if (i < lines.length) i += 1;
      blocks.push(`<pre><code>${codeLines.join('\n')}</code></pre>`);
      continue;
    }
    // Table: a row of pipes, immediately followed by a |---|---| separator row.
    if (/^\s*\|.*\|\s*$/.test(lines[i]) && lines[i + 1] && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      const splitRow = (row) => row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
      const header = splitRow(lines[i]);
      i += 2;
      const rows = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) { rows.push(splitRow(lines[i])); i += 1; }
      const thead = `<thead><tr>${header.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody>`;
      blocks.push(`<div class="jarvis-table-scroll"><table>${thead}${tbody}</table></div>`);
      continue;
    }
    // Bullet list: consecutive lines starting with - or *.
    if (/^\s*[-*]\s+/.test(lines[i])) {
      const items = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) { items.push(lines[i].replace(/^\s*[-*]\s+/, '')); i += 1; }
      blocks.push(`<ul>${items.map((it) => `<li>${inline(it)}</li>`).join('')}</ul>`);
      continue;
    }
    // Heading: a line starting with 1-6 #'s — rendered as a bold line, not shown with the literal #'s.
    const headingMatch = /^\s*(#{1,6})\s+(.*)$/.exec(lines[i]);
    if (headingMatch) {
      blocks.push(`<p><strong>${inline(headingMatch[2])}</strong></p>`);
      i += 1;
      continue;
    }
    // Paragraph: consecutive non-blank, non-table, non-list, non-heading lines, joined with <br>.
    // A lone pipe-row that isn't (yet) followed by a valid separator row — e.g. a table
    // header streamed in before its "|---|---|" line has arrived — matches none of the
    // branches above AND is explicitly excluded here, so without this fallback the loop
    // would never advance past it and would spin forever. Render it as plain text for
    // this pass; the next token's re-render picks it up as a real table once complete.
    const para = [];
    while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^\s*\|.*\|\s*$/.test(lines[i]) && !/^\s*[-*]\s+/.test(lines[i]) && !/^\s*#{1,6}\s+/.test(lines[i])) { para.push(lines[i]); i += 1; }
    if (para.length === 0) { para.push(lines[i]); i += 1; }
    blocks.push(`<p>${inline(para.join('<br>'))}</p>`);
  }
  return blocks.join('');
}
export function renderJarvisMessages() {
  const list = $('#jarvis-messages');
  list.innerHTML = jarvisMessages.map((m) => {
    // System notices may use role:user for provider context without looking like human turns.
    const visualRole = m.displayRole || m.role;
    const heading = visualRole === 'assistant' ? '<div class="jarvis-msg-head"><span>Jarvis Analysis</span></div>' : '';
    const bubble = m.content || m.pendingAction
      ? `<div class="jarvis-msg jarvis-msg-${escapeHtml(visualRole)}">${heading}${m.content ? renderJarvisMarkdown(m.content) : ''}${renderJarvisActionCard(m)}</div>` : '';
    return bubble + renderJarvisRetryButton(m);
  }).join('');
  list.scrollTop = list.scrollHeight;
  // Capped at write time only — bounds localStorage growth over a long-lived tab without
  // touching the live jarvisMessages array or what's sent to the server on the next turn.
  storageSet(JARVIS_MESSAGES_STORAGE_KEY, JSON.stringify(jarvisMessages.slice(-200)));
}
// Reads a fetch Response as Server-Sent Events, yielding each frame's `data:` payload
// parsed as JSON. Generic SSE plumbing, not tied to Jarvis specifically.
async function* readSSE(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const dataLines = frame.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
      if (!dataLines.length) continue;
      try { yield JSON.parse(dataLines.join('\n')); } catch { /* ignore a malformed frame rather than aborting the whole stream */ }
    }
  }
}
export async function sendJarvisMessage(text, { isRetry = false } = {}) {
  // The automatic retry (below) re-invokes this same function for the SAME user turn —
  // it must not push a second copy of the question the human never actually re-typed.
  // A manual Retry click goes through the normal (non-retry) path on purpose, since that
  // one really is a fresh turn appended after the failed attempt, not a resumption of it.
  if (!isRetry) {
    jarvisMessages.push({ role: 'user', content: text });
    renderJarvisMessages();
  }
  // In-progress bubble filled in token-by-token below; excluded from the request body
  // sent to the server (it's a UI-only placeholder with nothing in it yet).
  const assistantMsg = { role: 'assistant', content: '' };
  jarvisMessages.push(assistantMsg);
  renderJarvisMessages();
  // Only 'done' and 'error' are terminal SSE events. If the connection drops mid-stream
  // — a network hiccup or a proxy/load-balancer cutting an idle-too-long response short
  // — reader.read() resolves with `done: true` rather than throwing, so the for-await
  // loop below just ends normally with neither ever having arrived. Without this flag
  // that falls through silently: no exception, so the catch block never runs either, and
  // the bubble is left however it last was (empty, or mid-reply) forever, with nothing
  // telling the human Jarvis isn't still "thinking".
  let reachedTerminalEvent = false;
  // A dropped connection (network hiccup, proxy cutting an idle response short) is worth
  // one silent retry — the request itself never really failed. An explicit `error` event,
  // or a non-2xx response, is the server deliberately reporting a real, deterministic
  // failure (e.g. "assistant is not configured") that a retry cannot fix and would just
  // repeat identically, so those are never auto-retried.
  let retryable = true;
  try {
    const res = await fetch('/api/assistant/chat/stream', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ messages: jarvisMessages.slice(0, -1) }),
    });
    if (!res.ok) {
      retryable = false;
      const json = await res.json().catch(() => ({}));
      throw new Error(json.error || `${res.status}`);
    }
    for await (const evt of readSSE(res)) {
      if (evt.type === 'token') {
        assistantMsg.content += evt.text;
        renderJarvisMessages();
      } else if (evt.type === 'round_continue') {
        // This round turned out to be an internal read-tool call — its streamed text
        // was never meant to be shown (matches the non-streaming behavior, which
        // discards every intermediate round's visibleText too). Clear the bubble; the
        // next round starts filling it in fresh.
        assistantMsg.content = '';
        renderJarvisMessages();
      } else if (evt.type === 'done') {
        reachedTerminalEvent = true;
        // Authoritative final text replaces whatever streamed — self-heals any minor
        // mismatch between the server's fence-filtering and the fully-parsed reply.
        assistantMsg.content = evt.reply;
        if (evt.pendingAction) assistantMsg.pendingAction = { ...evt.pendingAction, resolved: null };
        if (evt.trimmed) jarvisMessages.unshift({ role: 'system', content: '(earlier messages were trimmed from this conversation to stay within length limits)' });
        renderJarvisMessages();
      } else if (evt.type === 'error') {
        reachedTerminalEvent = true;
        retryable = false;
        throw new Error(evt.message);
      }
    }
    if (!reachedTerminalEvent) throw new Error('the connection was interrupted before Jarvis finished replying');
  } catch (err) {
    // An empty in-progress bubble followed by a system error notice would look like a
    // stray blank reply — drop it first unless something (tokens, a pendingAction) had
    // already landed in it.
    const idx = jarvisMessages.indexOf(assistantMsg);
    const gotNothing = idx !== -1 && !assistantMsg.content && !assistantMsg.pendingAction;
    if (gotNothing) jarvisMessages.splice(idx, 1);
    // One silent, automatic retry — but only when nothing was lost (no tokens rendered
    // yet) AND the failure looks transient, same "bounded, best-effort recovery"
    // convention as the missing-directive nudge in runChatLoop. If a partial reply had
    // already streamed in, silently retrying would discard visible text the human already
    // read, which is worse than reporting the error — that case (and a retry that also
    // fails, or a non-retryable server error) falls through to a visible error notice with
    // a manual Retry button that re-asks the same question as a fresh turn, without
    // touching whatever's already in the transcript.
    // Chained (returned), not fire-and-forget: callers of sendJarvisMessage() await it, and
    // an un-awaited retry here would let this call's promise resolve before the retry's own
    // fetch/render/persist actually finishes, racing with anything that runs right after.
    if (gotNothing && !isRetry && retryable) return sendJarvisMessage(text, { isRetry: true });
    jarvisMessages.push({ role: 'system', content: `Unable to get a response: ${err.message}`, retryText: text });
    renderJarvisMessages();
  }
}

export function askJarvisAbout(promptText) {
  $('#jarvis-panel')?.classList.add('open');
  $('#jarvis-input')?.focus();
  sendJarvisMessage(promptText);
}

export function wireJarvis() {
  document.querySelectorAll('[data-jarvis-prompt]').forEach(button => button.addEventListener('click', () => {
    const input = $('#jarvis-input');
    if (!input) return;
    input.value = button.dataset.jarvisPrompt;
    input.focus();
  }));
  // Paint any conversation restored from localStorage immediately — nothing else triggers
  // a render until the human next sends a message or approves/rejects an action, so without
  // this the panel would look empty on open despite jarvisMessages already holding history.
  if (jarvisMessages.length) renderJarvisMessages();
  $('#jarvis-launcher')?.addEventListener('click', () => { $('#jarvis-panel').classList.add('open'); $('#jarvis-input')?.focus(); });
  $('#jarvis-close')?.addEventListener('click', () => {
    const panel = $('#jarvis-panel');
    if (panel?.classList.contains('embedded')) { showDashboard(); return; }
    panel?.classList.remove('open');
  });
}
