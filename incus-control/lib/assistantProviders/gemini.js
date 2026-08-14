// Google Gemini generateContent API. Note: the API key is a query parameter
// here, not a header — a genuine, documented difference from the other two
// providers, not an inconsistency to normalize away.
// `messages` is [{role:'user'|'assistant', content}] — Gemini's own API uses
// 'model' instead of 'assistant' for the assistant's turns, so that's remapped.
import { parseSSELines } from './sseParse.js';

export async function send({ apiKey, baseUrl, model, system, messages, fetchFn = fetch }) {
  const base = baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
  const url = `${base}/models/${model}:generateContent?key=${apiKey}`;
  const contents = messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ system_instruction: { parts: [{ text: system }] }, contents }),
  });
  const json = await res.json();
  if (!res.ok) {
    const e = new Error((json && json.error && json.error.message) || `Gemini API error ${res.status}`);
    e.statusCode = res.status; e.expose = true;
    throw e;
  }
  return (json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts && json.candidates[0].content.parts[0] && json.candidates[0].content.parts[0].text) || '';
}

// Gemini's streaming endpoint is a distinct method name (streamGenerateContent, not
// generateContent) rather than a body flag like the other two providers, with
// alt=sse requested explicitly to get Server-Sent Events instead of a JSON array.
export async function* stream({ apiKey, baseUrl, model, system, messages, fetchFn = fetch }) {
  const base = baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
  const url = `${base}/models/${model}:streamGenerateContent?alt=sse&key=${apiKey}`;
  const contents = messages.map((m) => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ system_instruction: { parts: [{ text: system }] }, contents }),
  });
  if (!res.ok) {
    const json = await res.json();
    const e = new Error((json && json.error && json.error.message) || `Gemini API error ${res.status}`);
    e.statusCode = res.status; e.expose = true;
    throw e;
  }
  for await (const data of parseSSELines(res.body)) {
    let json;
    try { json = JSON.parse(data); } catch { continue; }
    const token = json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts && json.candidates[0].content.parts[0] && json.candidates[0].content.parts[0].text;
    if (token) yield token;
  }
}
