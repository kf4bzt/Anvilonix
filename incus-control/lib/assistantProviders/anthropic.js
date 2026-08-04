// Anthropic Messages API. No SDK dependency — see lib/simplestreams.js for
// this codebase's established plain-fetch pattern for third-party APIs.

export async function send({ apiKey, baseUrl, model, system, text, fetchFn = fetch }) {
  const url = baseUrl ? `${baseUrl}/v1/messages` : 'https://api.anthropic.com/v1/messages';
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model, max_tokens: 1024, system, messages: [{ role: 'user', content: text }] }),
  });
  const json = await res.json();
  if (!res.ok) {
    const e = new Error((json && json.error && json.error.message) || `Anthropic API error ${res.status}`);
    e.statusCode = res.status; e.expose = true;
    throw e;
  }
  return (json.content && json.content[0] && json.content[0].text) || '';
}
