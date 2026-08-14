// Anthropic Messages API. No SDK dependency — see lib/simplestreams.js for
// this codebase's established plain-fetch pattern for third-party APIs.
// `messages` is [{role:'user'|'assistant', content}] — Anthropic's own API
// already wants roughly this exact shape, so no transformation is needed.
import { parseSSELines } from './sseParse.js';

export async function send({ apiKey, baseUrl, model, system, messages, fetchFn = fetch }) {
  const url = baseUrl ? `${baseUrl}/v1/messages` : 'https://api.anthropic.com/v1/messages';
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 1024, system, messages }),
  });
  const json = await res.json();
  if (!res.ok) {
    const e = new Error((json && json.error && json.error.message) || `Anthropic API error ${res.status}`);
    e.statusCode = res.status; e.expose = true;
    throw e;
  }
  return (json.content && json.content[0] && json.content[0].text) || '';
}

// Same request as send(), plus stream:true. Anthropic's streaming wire format uses
// named events, but the payload always carries its own "type" too, so reading only
// the `data:` line (like the other two providers) is enough — the event: line is
// redundant here and parseSSELines() already drops it.
export async function* stream({ apiKey, baseUrl, model, system, messages, fetchFn = fetch }) {
  const url = baseUrl ? `${baseUrl}/v1/messages` : 'https://api.anthropic.com/v1/messages';
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 1024, system, messages, stream: true }),
  });
  if (!res.ok) {
    const json = await res.json();
    const e = new Error((json && json.error && json.error.message) || `Anthropic API error ${res.status}`);
    e.statusCode = res.status; e.expose = true;
    throw e;
  }
  for await (const data of parseSSELines(res.body)) {
    let json;
    try { json = JSON.parse(data); } catch { continue; }
    if (json.type === 'content_block_delta' && json.delta && json.delta.type === 'text_delta' && json.delta.text) yield json.delta.text;
  }
}
