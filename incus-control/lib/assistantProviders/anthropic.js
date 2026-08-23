// Anthropic Messages API. No SDK dependency — see lib/simplestreams.js for
// this codebase's established plain-fetch pattern for third-party APIs.
//
// `messages` is the canonical shape from lib/assistantMessages.js:
// [{role:'user'|'assistant', content: ContentBlock[]}] where ContentBlock is
// {type:'text', text} | {type:'tool_use', id, name, input} |
// {type:'tool_result', toolUseId, toolName, content}. Anthropic's own wire
// shape already matches this almost exactly (it's what the canonical shape
// was modeled on) — the only rename needed is `toolUseId` -> Anthropic's
// `tool_use_id` on tool_result blocks, and `toolName` is dropped (Anthropic
// correlates a tool_result to its call by id, unlike Gemini).
import { parseSSELines } from './sseParse.js';

function toAnthropicMessages(messages) {
  return messages.map((m) => ({
    role: m.role,
    content: m.content.map((b) => {
      if (b.type === 'tool_result') return { type: 'tool_result', tool_use_id: b.toolUseId, content: b.content };
      return b; // 'text' and 'tool_use' blocks already match Anthropic's own shape.
    }),
  }));
}

// The tools array is identical across every call for a given policy config (it doesn't
// depend on conversation content), so marking a cache breakpoint on the last entry lets
// Anthropic reuse its processing of the whole array — including every earlier round of
// a read-tool loop within the same turn — instead of reprocessing it from scratch each time.
function toAnthropicTools(tools) {
  const converted = (tools || []).map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  if (converted.length) converted[converted.length - 1].cache_control = { type: 'ephemeral' };
  return converted;
}

// `system` is the full persona+policy+snapshot string every provider adapter receives;
// `systemStatic`, when given, is the identical-across-calls prefix of it (see
// routes/assistant.js's prepareChat). Splitting into a cached block (the prefix) plus an
// uncached block (the ever-changing snapshot suffix) is what makes the cache actually hit
// on later turns/rounds despite the snapshot itself changing — a single cache_control'd
// block covering the whole string would practically never hit, since it must match
// byte-for-byte. Falls back to the plain string (Anthropic's other valid `system` shape)
// whenever systemStatic is absent or doesn't actually prefix system — e.g. explainText()'s
// single-shot calls, which have no split and gain nothing from caching anyway.
function buildAnthropicSystem(system, systemStatic) {
  if (!systemStatic || !system.startsWith(systemStatic)) return system;
  const dynamic = system.slice(systemStatic.length);
  const blocks = [{ type: 'text', text: systemStatic, cache_control: { type: 'ephemeral' } }];
  if (dynamic) blocks.push({ type: 'text', text: dynamic });
  return blocks;
}

function fromAnthropicContent(content) {
  return (content || []).map((b) => {
    if (b.type === 'tool_use') return { type: 'tool_use', id: b.id, name: b.name, input: b.input };
    return { type: 'text', text: b.text || '' };
  });
}

async function throwOnError(res) {
  const json = await res.json();
  const e = new Error((json && json.error && json.error.message) || `Anthropic API error ${res.status}`);
  e.statusCode = res.status; e.expose = true;
  throw e;
}

export async function send({ apiKey, baseUrl, model, system, systemStatic, messages, tools, fetchFn = fetch }) {
  const url = baseUrl ? `${baseUrl}/v1/messages` : 'https://api.anthropic.com/v1/messages';
  const body = { model, max_tokens: 1024, system: buildAnthropicSystem(system, systemStatic), messages: toAnthropicMessages(messages) };
  if (tools && tools.length) body.tools = toAnthropicTools(tools);
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) return throwOnError(res);
  const json = await res.json();
  const base = { role: 'assistant', content: fromAnthropicContent(json.content) };
  return json.usage ? { ...base, usage: toUsage(json.usage) } : base;
}

// cache_creation_input_tokens/cache_read_input_tokens are only ever present when this
// call actually used a cache_control breakpoint (see buildAnthropicSystem/toAnthropicTools
// above) — 0 otherwise, never undefined, so callers can sum them unconditionally.
function toUsage(usage) {
  return {
    inputTokens: usage.input_tokens || 0,
    outputTokens: usage.output_tokens || 0,
    cacheWriteTokens: usage.cache_creation_input_tokens || 0,
    cacheReadTokens: usage.cache_read_input_tokens || 0,
  };
}

// Same request as send(), plus stream:true. Anthropic's streaming wire format uses
// named events, but the payload always carries its own "type" too, so reading only
// the `data:` line (like the other two providers) is enough — the event: line is
// redundant here and parseSSELines() already drops it.
//
// A tool_use content block streams as content_block_start (type:'tool_use', carries
// id/name) -> one or more content_block_delta with delta.type === 'input_json_delta'
// (delta.partial_json fragments to accumulate) -> content_block_stop (parse the
// accumulated JSON string). Text blocks stream as content_block_delta with
// delta.type === 'text_delta'. Yields a discriminated {type:'text_delta', text} |
// {type:'tool_use', id, name, input} event stream — see lib/assistant.js and
// routes/assistant.js's streamRoundToClient for how these are consumed.
export async function* stream({ apiKey, baseUrl, model, system, systemStatic, messages, tools, fetchFn = fetch }) {
  const url = baseUrl ? `${baseUrl}/v1/messages` : 'https://api.anthropic.com/v1/messages';
  const body = { model, max_tokens: 1024, system: buildAnthropicSystem(system, systemStatic), messages: toAnthropicMessages(messages), stream: true };
  if (tools && tools.length) body.tools = toAnthropicTools(tools);
  const res = await fetchFn(url, {
    method: 'POST',
    headers: { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) return throwOnError(res);
  let pending = null; // { id, name, jsonStr } for the tool_use block currently being accumulated
  // Cache token counts (like input_tokens) are only ever reported on message_start's
  // usage, never on message_delta's — there's nothing incremental to accumulate.
  let inputTokens = 0;
  let cacheWriteTokens = 0;
  let cacheReadTokens = 0;
  for await (const data of parseSSELines(res.body)) {
    let json;
    try { json = JSON.parse(data); } catch { continue; }
    if (json.type === 'message_start' && json.message && json.message.usage) {
      inputTokens = json.message.usage.input_tokens || 0;
      cacheWriteTokens = json.message.usage.cache_creation_input_tokens || 0;
      cacheReadTokens = json.message.usage.cache_read_input_tokens || 0;
    } else if (json.type === 'content_block_start' && json.content_block && json.content_block.type === 'tool_use') {
      pending = { id: json.content_block.id, name: json.content_block.name, jsonStr: '' };
    } else if (json.type === 'content_block_delta' && json.delta) {
      if (json.delta.type === 'text_delta' && json.delta.text) yield { type: 'text_delta', text: json.delta.text };
      else if (json.delta.type === 'input_json_delta' && pending) pending.jsonStr += json.delta.partial_json || '';
    } else if (json.type === 'content_block_stop' && pending) {
      let input;
      try { input = pending.jsonStr ? JSON.parse(pending.jsonStr) : {}; } catch { input = {}; }
      yield { type: 'tool_use', id: pending.id, name: pending.name, input };
      pending = null;
    } else if (json.type === 'message_delta' && json.usage) {
      yield { type: 'usage', inputTokens, outputTokens: json.usage.output_tokens || 0, cacheWriteTokens, cacheReadTokens };
    }
  }
}
