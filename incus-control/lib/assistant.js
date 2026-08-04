// Thin wrapper around Anthropic's Messages API. No SDK dependency — a single
// well-scoped HTTP call, matching this codebase's existing pattern for
// third-party API calls (see lib/simplestreams.js).

// NOTE: this model identifier could not be verified against Anthropic's live
// model catalog while writing this code (no real API key available in this
// environment) — confirm/update it against Anthropic's current model list on
// first real use.
const MODEL = 'claude-3-5-haiku-latest';

const SYSTEM_PROMPTS = {
  log: 'You are helping a system administrator understand log output from Incus Control, a web-based management platform for Incus containers and virtual machines. Explain what the following log output means in plain language: what happened, whether it indicates a problem, and what (if anything) the administrator should look into. Be concise — a few sentences, not an essay.',
};
const DEFAULT_SYSTEM_PROMPT = 'You are helping a system administrator understand output from Incus Control, a web-based management platform for Incus containers and virtual machines. Explain the following in plain language, concisely.';

export async function explainText({ apiKey, text, kind, fetchFn = fetch }) {
  const system = SYSTEM_PROMPTS[kind] || DEFAULT_SYSTEM_PROMPT;
  const res = await fetchFn('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify({ model: MODEL, max_tokens: 1024, system, messages: [{ role: 'user', content: text }] }),
  });
  const json = await res.json();
  if (!res.ok) {
    const e = new Error((json && json.error && json.error.message) || `Anthropic API error ${res.status}`);
    e.statusCode = res.status; e.expose = true;
    throw e;
  }
  return (json.content && json.content[0] && json.content[0].text) || '';
}
