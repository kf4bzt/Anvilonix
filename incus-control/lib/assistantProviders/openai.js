// OpenAI chat/completions API. Also serves local Ollama instances, which
// expose an OpenAI-compatible endpoint — Ollama is just this same module
// pointed at a local baseUrl with no real apiKey, not a separate integration.
// Native tool-calling is attempted for Ollama too, through this same
// translation — local-model tool-calling support varies, which is an
// accepted risk, not something this module works around.
//
// `messages` is the canonical shape from lib/assistantMessages.js:
// [{role:'user'|'assistant', content: ContentBlock[]}]. OpenAI's one real
// structural divergence from that shape: a tool result is its own `role:'tool'`
// message (not a user-role wrapper), and a tool call lives in a dedicated
// `tool_calls` array on the assistant message rather than inline content.
import { parseSSELines } from './sseParse.js';

function toOpenAIMessages(system, messages) {
  const out = [{ role: 'system', content: system }];
  for (const m of messages) {
    const toolResults = m.content.filter((b) => b.type === 'tool_result');
    if (toolResults.length) {
      for (const tr of toolResults) out.push({ role: 'tool', tool_call_id: tr.toolUseId, content: tr.content });
      continue;
    }
    const text = m.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const toolUse = m.content.filter((b) => b.type === 'tool_use');
    if (toolUse.length) {
      out.push({
        role: m.role,
        content: text || null,
        tool_calls: toolUse.map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: JSON.stringify(b.input) } })),
      });
    } else {
      out.push({ role: m.role, content: text });
    }
  }
  return out;
}

function toOpenAITools(tools) {
  return (tools || []).map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.parameters } }));
}

function parseArgs(argsStr) {
  try { return argsStr ? JSON.parse(argsStr) : {}; } catch { return {}; }
}

// Only the FIRST tool call is ever acted on per round (see extractToolUse in
// lib/assistantMessages.js) — a response with multiple is not expected given
// this app's system prompt, but if one arrives, later calls are dropped, not
// an oversight.
function fromOpenAIMessage(message) {
  const content = [];
  if (message.content) content.push({ type: 'text', text: message.content });
  const tc = message.tool_calls && message.tool_calls[0];
  if (tc) content.push({ type: 'tool_use', id: tc.id, name: tc.function.name, input: parseArgs(tc.function.arguments) });
  return { role: 'assistant', content };
}

async function throwOnError(res) {
  const json = await res.json();
  const e = new Error((json && json.error && json.error.message) || `OpenAI-compatible API error ${res.status}`);
  e.statusCode = res.status; e.expose = true;
  throw e;
}

export async function send({ apiKey, baseUrl, model, system, messages, tools, fetchFn = fetch }) {
  const url = `${baseUrl || 'https://api.openai.com/v1'}/chat/completions`;
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const body = { model, max_tokens: 1024, messages: toOpenAIMessages(system, messages) };
  if (tools && tools.length) body.tools = toOpenAITools(tools);
  const res = await fetchFn(url, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) return throwOnError(res);
  const json = await res.json();
  const message = (json.choices && json.choices[0] && json.choices[0].message) || {};
  const parsed = fromOpenAIMessage(message);
  return json.usage ? { ...parsed, usage: { inputTokens: json.usage.prompt_tokens || 0, outputTokens: json.usage.completion_tokens || 0 } } : parsed;
}

// Same request as send(), plus stream:true. Terminates with a literal "data: [DONE]"
// frame per the OpenAI streaming spec — parseSSELines() yields it as the string
// "[DONE]" (not valid JSON), so it's checked for before attempting to parse.
//
// A streamed tool call's id/name arrive on the FIRST delta carrying that
// tool_calls[i] (keyed by array index, since multiple tool calls could
// interleave by index even though only index 0 is ever used here); further
// deltas at the same index carry only incremental `arguments` fragments.
// Accumulated tool calls are finalized and yielded once the stream ends.
export async function* stream({ apiKey, baseUrl, model, system, messages, tools, fetchFn = fetch }) {
  const url = `${baseUrl || 'https://api.openai.com/v1'}/chat/completions`;
  const headers = { 'content-type': 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  const body = { model, max_tokens: 1024, messages: toOpenAIMessages(system, messages), stream: true, stream_options: { include_usage: true } };
  if (tools && tools.length) body.tools = toOpenAITools(tools);
  const res = await fetchFn(url, { method: 'POST', headers, body: JSON.stringify(body) });
  if (!res.ok) return throwOnError(res);
  const pending = new Map(); // index -> { id, name, argsStr }
  for await (const data of parseSSELines(res.body)) {
    if (data === '[DONE]') break;
    let json;
    try { json = JSON.parse(data); } catch { continue; }
    // The stream_options.include_usage final chunk carries usage but an empty choices array —
    // checked independently of the delta branch below, not as an else, since a provider could
    // in principle send both in the same frame.
    if (json.usage) yield { type: 'usage', inputTokens: json.usage.prompt_tokens || 0, outputTokens: json.usage.completion_tokens || 0 };
    const delta = json.choices && json.choices[0] && json.choices[0].delta;
    if (!delta) continue;
    if (delta.content) yield { type: 'text_delta', text: delta.content };
    for (const tc of delta.tool_calls || []) {
      const entry = pending.get(tc.index) || { id: undefined, name: undefined, argsStr: '' };
      if (tc.id) entry.id = tc.id;
      if (tc.function && tc.function.name) entry.name = tc.function.name;
      if (tc.function && tc.function.arguments) entry.argsStr += tc.function.arguments;
      pending.set(tc.index, entry);
    }
  }
  for (const entry of pending.values()) yield { type: 'tool_use', id: entry.id, name: entry.name, input: parseArgs(entry.argsStr) };
}
