// Google Gemini generateContent API. Note: the API key is a query parameter
// here, not a header — a genuine, documented difference from the other two
// providers, not an inconsistency to normalize away.
// `messages` is [{role:'user'|'assistant', content}] — Gemini's own API uses
// 'model' instead of 'assistant' for the assistant's turns, so that's remapped.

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
