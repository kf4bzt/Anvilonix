// Bounded plain-text output, including ANSI sequences split across stream frames.
export function createLogBuffer(limit = 65536) {
    let text = '', mode = 'text', previousCR = false, truncated = false;
    function append(value) {
        const output = [];
        for (const char of String(value)) {
            const code = char.codePointAt(0);
            if (mode === 'osc') {
                if (char === '\x07' || char === '\u009c') mode = 'text';
                else if (char === '\x1b') mode = 'osc-escape';
                continue;
            }
            if (mode === 'osc-escape') { mode = char === '\\' ? 'text' : char === '\x1b' ? 'osc-escape' : 'osc'; continue; }
            if (mode === 'escape') {
                if (char === '[') mode = 'csi';
                else if (char === ']') mode = 'osc';
                else if (code >= 0x30 && code <= 0x7e) mode = 'text';
                continue;
            }
            if (mode === 'csi') {
                if (char === '\x1b') mode = 'escape';
                else if (code >= 0x40 && code <= 0x7e) mode = 'text';
                continue;
            }
            if (char === '\x1b') { mode = 'escape'; continue; }
            if (char === '\u009b') { mode = 'csi'; continue; }
            if (char === '\u009d') { mode = 'osc'; continue; }
            if (previousCR && char === '\n') { previousCR = false; continue; }
            previousCR = char === '\r';
            if (char === '\r') output.push('\n');
            else if (char === '\n' || char === '\t' || (code >= 32 && !(code >= 127 && code <= 159))) output.push(char);
        }
        text += output.join('');
        if (text.length > limit) { text = text.slice(-limit); truncated = true; }
        return text;
    }
    return {
        append,
        replace(value) { text = ''; mode = 'text'; previousCR = false; truncated = false; return append(value); },
        get text() { return text; },
        get truncated() { return truncated; },
    };
}

export function filterLog(text, query) {
    if (!query) return text;
    const needle = query.toLowerCase();
    return text.split('\n').filter(line => line.toLowerCase().includes(needle)).join('\n');
}
