// Google Gemini generateContent API. Note: the API key is a query parameter
// here, not a header — a genuine, documented difference from the other two
// providers, not an inconsistency to normalize away.
//
// `messages` is the canonical shape from lib/assistantMessages.js. Gemini's
// own API uses 'model' instead of 'assistant' for the assistant's turns (that
// remap already existed), and represents tool calls/results as `functionCall`/
// `functionResponse` parts rather than Anthropic/OpenAI-style typed blocks
// with an explicit id — Gemini correlates a function response to its call by
// NAME, not by id, so a `tool_use.id` is synthesized here purely for this
// app's own internal bookkeeping; nothing round-trips it back to Gemini.
import { randomUUID } from 'node:crypto';
import { parseSSELines } from './sseParse.js';

function toGeminiContents(messages) {
  return messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: m.content.map((b) => {
      if (b.type === 'tool_use') return { functionCall: { name: b.name, args: b.input } };
      if (b.type === 'tool_result') return { functionResponse: { name: b.toolName, response: { content: b.content } } };
      return { text: b.text };
    }),
  }));
}

function toGeminiTools(tools) {
  if (!tools || !tools.length) return undefined;
  return [{ function_declarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })) }];
}

// At most one tool call is ever acted on per round (see extractToolUse in
// lib/assistantMessages.js), so only the first functionCall part found is
// synthesized into a tool_use block; any further ones are dropped.
function fromGeminiParts(parts) {
  const content = [];
  let tookToolUse = false;
  for (const part of parts || []) {
    if (part.text) content.push({ type: 'text', text: part.text });
    else if (part.functionCall && !tookToolUse) {
      content.push({ type: 'tool_use', id: randomUUID(), name: part.functionCall.name, input: part.functionCall.args || {} });
      tookToolUse = true;
    }
  }
  return content;
}

async function throwOnError(res) {
  const json = await res.json();
  const e = new Error((json && json.error && json.error.message) || `Gemini API error ${res.status}`);
  e.statusCode = res.status; e.expose = true;
  throw e;
}

export async function send({ apiKey, baseUrl, model, system, messages, tools, fetchFn = fetch }) {
  const base = baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
  const url = `${base}/models/${model}:generateContent?key=${apiKey}`;
  const body = { system_instruction: { parts: [{ text: system }] }, contents: toGeminiContents(messages) };
  const geminiTools = toGeminiTools(tools);
  if (geminiTools) body.tools = geminiTools;
  const res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) return throwOnError(res);
  const json = await res.json();
  const parts = json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts;
  const result = { role: 'assistant', content: fromGeminiParts(parts) };
  return json.usageMetadata ? { ...result, usage: { inputTokens: json.usageMetadata.promptTokenCount || 0, outputTokens: json.usageMetadata.candidatesTokenCount || 0 } } : result;
}

// Gemini's streaming endpoint is a distinct method name (streamGenerateContent, not
// generateContent) rather than a body flag like the other two providers, with
// alt=sse requested explicitly to get Server-Sent Events instead of a JSON array.
//
// UNVERIFIED ASSUMPTION, flagged rather than hand-waved: a functionCall part is
// assumed to arrive atomically in a single SSE frame (Gemini does not fragment
// function-call arguments token-by-token the way OpenAI/Anthropic do). If this
// turns out false in the wild, this adapter would need the same cross-chunk
// accumulator pattern as openai.js's stream() — a functionCall arriving split
// across frames would currently be misparsed (each partial frame's args are
// taken as complete). See test/assistant-provider-gemini.test.js for a fixture
// documenting this assumption.
export async function* stream({ apiKey, baseUrl, model, system, messages, tools, fetchFn = fetch }) {
  const base = baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
  const url = `${base}/models/${model}:streamGenerateContent?alt=sse&key=${apiKey}`;
  const body = { system_instruction: { parts: [{ text: system }] }, contents: toGeminiContents(messages) };
  const geminiTools = toGeminiTools(tools);
  if (geminiTools) body.tools = geminiTools;
  const res = await fetchFn(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  if (!res.ok) return throwOnError(res);
  for await (const data of parseSSELines(res.body)) {
    let json;
    try { json = JSON.parse(data); } catch { continue; }
    const parts = json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts;
    for (const part of parts || []) {
      if (part.text) yield { type: 'text_delta', text: part.text };
      else if (part.functionCall) yield { type: 'tool_use', id: randomUUID(), name: part.functionCall.name, input: part.functionCall.args || {} };
    }
    if (json.usageMetadata) yield { type: 'usage', inputTokens: json.usageMetadata.promptTokenCount || 0, outputTokens: json.usageMetadata.candidatesTokenCount || 0 };
  }
}
