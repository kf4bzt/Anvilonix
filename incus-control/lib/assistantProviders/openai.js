// OpenAI chat/completions API. Also serves local Ollama instances, which
// expose an OpenAI-compatible endpoint — Ollama is just this same module
// pointed at a local baseUrl with no real apiKey, not a separate integration.
// `messages` is [{role:'user'|'assistant', content}] — appended after a
// synthesized {role:'system', content:system} message.
import { parseSSELines } from './sseParse.js';

export async function send({ apiKey, baseUrl, model, system, messages, fetchFn = fetch }) {
  const url = `${baseUrl || 'https://api.openai.com/v1'}/chat/completions`;
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetchFn(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model, max_tokens: 1024, messages: [{ role: 'system', content: system }, ...messages] }),
  });
  const json = await res.json();
  if (!res.ok) {
    const e = new Error((json && json.error && json.error.message) || `OpenAI-compatible API error ${res.status}`);
    e.statusCode = res.status; e.expose = true;
    throw e;
  }
  return (json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content) || '';
}

// Same request as send(), plus stream:true. Terminates with a literal "data: [DONE]"
// frame per the OpenAI streaming spec — parseSSELines() yields it as the string
// "[DONE]" (not valid JSON), so it's checked for before attempting to parse.
export async function* stream({ apiKey, baseUrl, model, system, messages, fetchFn = fetch }) {
  const url = `${baseUrl || 'https://api.openai.com/v1'}/chat/completions`;
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const res = await fetchFn(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({ model, max_tokens: 1024, messages: [{ role: 'system', content: system }, ...messages], stream: true }),
  });
  if (!res.ok) {
    const json = await res.json();
    const e = new Error((json && json.error && json.error.message) || `OpenAI-compatible API error ${res.status}`);
    e.statusCode = res.status; e.expose = true;
    throw e;
  }
  for await (const data of parseSSELines(res.body)) {
    if (data === '[DONE]') return;
    let json;
    try { json = JSON.parse(data); } catch { continue; }
    const token = json.choices && json.choices[0] && json.choices[0].delta && json.choices[0].delta.content;
    if (token) yield token;
  }
}
