import { createLogBuffer, filterLog } from './log-buffer.js';

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);

export function logViewerMarkup(sources) {
    if (!sources.length) return '<p class="muted">No boot log sources reported.</p><button class="secondary" data-refresh-sources>Refresh sources</button>';
    return `<p class="muted">Read-only console and boot logs; file logs can include earlier boots. Live follow is console-only. Pausing disconnects; output during gaps may be missing.</p>
      <div class="log-viewer-controls">
        <label for="boot-log-source">Log source<select id="boot-log-source" data-boot-source>${sources.map(source => `<option value="${escape(source.source)}"${source.source === 'console' ? ' selected' : ''}>${escape(source.label)}</option>`).join('')}</select></label>
        <button class="secondary" data-refresh-log>Refresh log</button>
        <button class="secondary" data-refresh-sources>Refresh sources</button>
        <button class="secondary" data-follow-log aria-pressed="false">Follow live</button>
      </div>
      <div class="log-viewer-controls">
        <label for="boot-log-search">Search captured output<input type="search" id="boot-log-search" data-log-search placeholder="Filter matching lines…" autocomplete="off"></label>
        <button class="secondary" data-download-log disabled>Download captured log</button>
      </div>
      <p class="muted" data-log-status role="status"></p>
      <p class="muted" data-log-retention></p>
      <pre class="spec-preview boot-output live-log-output" data-boot-content tabindex="0" aria-label="Log output"></pre>`;
}

export function mountLogViewer({ root, api, basePath, name, isCurrent = () => true, reloadSources,
    socketFactory = url => new WebSocket(url), limit = 65536 }) {
    const source = root.querySelector('[data-boot-source]');
    if (!source) {
        const refresh = root.querySelector('[data-refresh-sources]');
        refresh?.addEventListener('click', reloadSources);
        return { read: async () => {}, destroy: () => refresh?.removeEventListener('click', reloadSources) };
    }
    const content = root.querySelector('[data-boot-content]'), status = root.querySelector('[data-log-status]');
    const retention = root.querySelector('[data-log-retention]'), follow = root.querySelector('[data-follow-log]');
    const search = root.querySelector('[data-log-search]'), download = root.querySelector('[data-download-log]');
    const buffer = createLogBuffer(limit), listeners = [];
    let alive = true, socket = null, connectRequest = null, readRequest = null, readVersion = 0, followVersion = 0;
    let mode = 'idle', lastSource = source.value, reading = false, snapshotTruncated = false;
    const current = () => alive && isCurrent();
    function bind(element, event, listener) {
        element.addEventListener(event, listener);
        listeners.push(() => element.removeEventListener(event, listener));
    }
    function controls() {
        follow.disabled = reading || mode === 'connecting' || source.value !== 'console';
        follow.textContent = mode === 'live' ? 'Pause live' : mode === 'paused' || mode === 'closed' ? 'Resume live' : 'Follow live';
        follow.setAttribute('aria-pressed', String(mode === 'live'));
        follow.title = source.value === 'console' ? 'Read console output without sending input.' : 'Live follow is available for console output only.';
        download.disabled = !buffer.text.length;
    }
    function render(scroll = false) {
        if (!current()) return;
        const atBottom = content.scrollHeight - content.scrollTop - content.clientHeight < 32;
        const filtered = filterLog(buffer.text, search.value);
        content.textContent = filtered || (buffer.text && search.value ? 'No matching log lines.' : 'No output recorded for this source.');
        retention.textContent = `${snapshotTruncated || buffer.truncated ? 'Earlier output was truncated. ' : ''}Up to ${limit.toLocaleString()} captured characters are retained. ${search.value ? 'Search filters displayed lines; downloads include the retained output.' : 'Downloads include the retained output.'}`;
        controls();
        if (scroll || atBottom) content.scrollTop = content.scrollHeight;
    }
    function disconnect(nextMode = 'paused') {
        followVersion++;
        connectRequest?.abort(); connectRequest = null;
        const previous = socket; socket = null;
        if (previous && previous.readyState < 2) previous.close();
        mode = nextMode;
    }
    async function read() {
        if (!current()) return;
        disconnect('idle');
        readRequest?.abort();
        const controller = new AbortController(), sequence = ++readVersion, selected = source.value;
        readRequest = controller; reading = true;
        if (lastSource !== selected) { buffer.replace(''); snapshotTruncated = false; }
        lastSource = selected;
        status.textContent = 'Reading selected log…'; render();
        try {
            const result = await api(`${basePath}/boot-log?source=${encodeURIComponent(selected)}`, { signal: controller.signal });
            if (!current() || sequence !== readVersion) return;
            if (typeof result.content !== 'string') throw new Error('Log output is unavailable.');
            if (selected === 'console') buffer.append(result.content);
            else buffer.replace(result.content);
            snapshotTruncated = selected === 'console' ? snapshotTruncated || !!result.truncated : !!result.truncated;
            status.textContent = `Read ${new Date(result.checkedAt).toLocaleString()}. ${selected === 'console' ? 'Follow live to capture new console output.' : 'File snapshot; use Refresh log for newer output.'}`;
            render(true);
        } catch (error) {
            if (current() && sequence === readVersion && !controller.signal.aborted) status.textContent = `Selected log unavailable: ${error.message}. Refresh sources if the log was rotated or removed.`;
        } finally {
            if (current() && sequence === readVersion) { reading = false; readRequest = null; controls(); }
        }
    }
    async function start() {
        if (!current() || reading || mode === 'connecting' || source.value !== 'console') return;
        const sequence = ++followVersion, controller = new AbortController();
        connectRequest = controller; mode = 'connecting'; controls();
        status.textContent = 'Connecting to live console output…';
        try {
            const response = await api(`${basePath}/logs/follow`, { method: 'POST', body: '{}', signal: controller.signal });
            if (!current() || sequence !== followVersion || controller.signal.aborted || source.value !== 'console') return;
            if (typeof response.ticket !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(response.ticket)) throw new Error('Invalid live log ticket.');
            const url = new URL('/workspace/logs-follow', location.href);
            url.protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'; url.searchParams.set('ticket', response.ticket);
            const stream = socketFactory(url.href), decoder = new TextDecoder();
            stream.binaryType = 'arraybuffer'; socket = stream;
            const ours = () => current() && socket === stream && sequence === followVersion;
            stream.onmessage = event => {
                if (!ours()) return;
                if (typeof event.data === 'string') {
                    let message;
                    try { message = JSON.parse(event.data); } catch { return; }
                    if (message.type === 'ready') { mode = 'live'; status.textContent = 'Following live console output. Pause disconnects and retains the captured text.'; controls(); }
                    return;
                }
                buffer.append(decoder.decode(event.data, { stream: true })); render();
            };
            stream.onclose = () => {
                if (!ours()) return;
                buffer.append(decoder.decode()); socket = null; mode = 'closed';
                status.textContent = 'Live logs disconnected. Resume to reconnect; output during gaps may be missing.'; render();
            };
            stream.onerror = () => { if (ours()) status.textContent = 'Live connection failed. Check the instance console and sign-in session, then Resume.'; };
        } catch (error) {
            if (current() && sequence === followVersion && !controller.signal.aborted) {
                mode = 'closed'; status.textContent = `Live logs unavailable: ${error.message}`; controls();
            }
        } finally { if (sequence === followVersion) connectRequest = null; }
    }
    bind(follow, 'click', () => {
        if (mode === 'live') { disconnect(); status.textContent = 'Paused. Captured output is retained; new output is not being captured.'; controls(); }
        else void start();
    });
    bind(source, 'change', () => { void read(); });
    bind(root.querySelector('[data-refresh-log]'), 'click', () => { void read(); });
    bind(root.querySelector('[data-refresh-sources]'), 'click', reloadSources);
    bind(search, 'input', () => render());
    bind(download, 'click', () => {
        if (!current() || !buffer.text.length) return;
        const url = URL.createObjectURL(new Blob([buffer.text], { type: 'text/plain;charset=utf-8' }));
        const anchor = document.createElement('a'); anchor.href = url;
        anchor.download = `${name}-${source.value}-${new Date().toISOString().replace(/[:.]/g, '-')}.log`;
        document.body.append(anchor); anchor.click(); anchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
    });
    render();
    return { read, destroy() {
        if (!alive) return;
        alive = false; readVersion++; readRequest?.abort(); disconnect('closed');
        for (const remove of listeners) remove();
    } };
}
