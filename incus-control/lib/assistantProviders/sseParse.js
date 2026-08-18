// Parses a fetch Response body as Server-Sent Events, yielding each frame's `data:`
// payload as a raw string. JSON parsing is left to the caller — the payload shape
// differs per provider (Anthropic/OpenAI/Gemini), but the SSE line framing itself
// (blank-line-delimited frames, `data:` prefix) is identical across all three, so
// only this low-level part is shared.
export async function* parseSSELines(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    // Normalize CRLF to LF — Gemini's streamGenerateContent SSE frames are
    // separated by \r\n\r\n, not \n\n, unlike Anthropic/OpenAI. Done on the
    // whole accumulated buffer (not per-chunk) so a \r/\n pair split across
    // two reads is still normalized correctly.
    buffer = buffer.replace(/\r\n/g, '\n');
    let idx;
    while ((idx = buffer.indexOf('\n\n')) !== -1) {
      const frame = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 2);
      const dataLines = frame.split('\n').filter((l) => l.startsWith('data:')).map((l) => l.slice(5).trim());
      if (dataLines.length) yield dataLines.join('\n');
    }
  }
}
