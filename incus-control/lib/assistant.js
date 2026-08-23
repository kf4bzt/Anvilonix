// Factory that resolves ONE active provider (Anthropic, OpenAI, Gemini,
// OpenRouter, or a local Ollama instance reached via the OpenAI-compatible
// module) at construction time, matching this codebase's established
// createXStore/createIncusClient factory pattern. kind-based system-prompt
// selection is provider-agnostic and lives here (for the single-shot
// explainText only — chat's system prompt is caller-supplied, since it
// carries live snapshot data this factory has no access to).
import { send as sendAnthropic, stream as streamAnthropic } from './assistantProviders/anthropic.js';
import { send as sendOpenAI, stream as streamOpenAI } from './assistantProviders/openai.js';
import { send as sendGemini, stream as streamGemini } from './assistantProviders/gemini.js';
import { textMessage, extractText } from './assistantMessages.js';

const SYSTEM_PROMPTS = {
  log: 'You are helping a system administrator understand log output from Anvilonix, a web-based management platform for Incus containers and virtual machines. Explain what the following log output means in plain language: what happened, whether it indicates a problem, and what (if anything) the administrator should look into. Be concise — a few sentences, not an essay.',
  alert: 'You are helping a system administrator understand an alert firing in Anvilonix, a web-based management platform for Incus containers and virtual machines. Explain in plain language what the following alert means, why it likely fired, and what the administrator should check or do about it. Be concise — a few sentences, not an essay.',
  confidence: 'You are helping a system administrator understand an operational confidence score in Anvilonix, a web-based management platform for Incus containers and virtual machines. The score is a weighted combination of factors (uptime, backups, host health, storage, network, and maintenance). Explain in plain language why the following workload has the score it does, focusing on its weakest factor(s), and what the administrator could do to improve it. Be concise — a few sentences, not an essay.',
  audit: 'You are helping a system administrator understand a failed or denied action recorded in the audit log of Anvilonix, a web-based management platform for Incus containers and virtual machines. Explain in plain language what the following audit log entry likely means and, if it looks like a genuine problem rather than access control working as intended, what the administrator should check. Be concise — a few sentences, not an essay.',
  update: 'You are helping a system administrator understand a flagged update in Anvilonix, a web-based management platform for Incus containers and virtual machines — this may be an outdated Incus daemon version, a version mismatch across cluster members, a stale instance image build, or pending guest OS package updates. Explain in plain language what the following flagged update means and what upgrading would involve. Be concise — a few sentences, not an essay.',
  createInstance: 'You are helping a system administrator configure a new Incus container or virtual machine in Anvilonix, a web-based management platform for Incus containers and virtual machines. You are reviewing a proposed instance-creation spec that has NOT been created yet — you are not creating, changing, or about to change anything yourself. Suggest concrete, specific improvements: resource sizing (cpu/memory/disk) appropriate for the image, any profile the workload likely needs (e.g. GPU passthrough, extra storage) that appears to be missing, and anything about the network exposure that looks unintentional. If the spec looks reasonable as-is, say so briefly rather than inventing concerns. Be concise — a few sentences, not an essay.',
};
const DEFAULT_SYSTEM_PROMPT = 'You are helping a system administrator understand output from Anvilonix, a web-based management platform for Incus containers and virtual machines. Explain the following in plain language, concisely.';

// Anthropic's model ID was already confirmed current as of the prior phase.
const DEFAULT_MODELS = {
  anthropic: 'claude-haiku-4-5-20251001',
  // UNVERIFIED placeholder — this plan could not confirm OpenAI's current model
  // catalog. Override via the Jarvis AI tab's model field if this has since changed/retired.
  openai: 'gpt-4o-mini',
  // Confirmed live 2026-08-18: gemini-2.0-flash is retired — the Gemini API's own
  // error response for that model ID names gemini-3.6-flash as its replacement.
  gemini: 'gemini-3.6-flash',
  // No universally-correct default exists for a self-hosted Ollama instance —
  // this depends entirely on what the operator has pulled locally. Almost
  // certainly needs a model override set explicitly (Jarvis AI tab) for a real deployment.
  ollama: 'llama3.1',
  // UNVERIFIED placeholder — OpenRouter model IDs are "vendor/model" strings from
  // its own catalog, not a provider-native name. Override via the Jarvis AI tab's
  // model field; pick one that supports tool calling (OpenRouter's model listing
  // flags this per-model) since Jarvis relies on it for read/write actions.
  openrouter: 'openai/gpt-4o-mini',
};

// OpenRouter's baseUrl is fixed, not user-configurable — it rides the OpenAI-
// compatible adapter the same way Ollama does, but unlike Ollama (a variable,
// self-hosted address) there's only ever one correct OpenRouter endpoint.
const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

function requiredCredentialPresent(provider, apiKey, baseUrl) {
  if (provider === 'ollama') return !!baseUrl;
  if (provider === 'anthropic' || provider === 'openai' || provider === 'gemini' || provider === 'openrouter') return !!apiKey;
  return false;
}

export function createAssistant({ provider, apiKey, baseUrl, model } = {}) {
  const enabled = requiredCredentialPresent(provider, apiKey, baseUrl);
  const resolvedModelName = model || DEFAULT_MODELS[provider];

  // systemStatic (the cacheable persona+policy prefix of `system`, see routes/assistant.js's
  // prepareChat) only means anything to the Anthropic adapter today — every other adapter's
  // send()/stream() simply ignores the extra field via destructuring and uses `system` whole.
  function dispatch({ system, systemStatic, messages, tools, resolvedModel }) {
    if (provider === 'anthropic') return sendAnthropic({ apiKey, baseUrl, model: resolvedModel, system, systemStatic, messages, tools });
    if (provider === 'openai') return sendOpenAI({ apiKey, baseUrl, model: resolvedModel, system, messages, tools });
    if (provider === 'gemini') return sendGemini({ apiKey, baseUrl, model: resolvedModel, system, messages, tools });
    if (provider === 'ollama') return sendOpenAI({ apiKey: '', baseUrl: `${baseUrl}/v1`, model: resolvedModel, system, messages, tools });
    if (provider === 'openrouter') return sendOpenAI({ apiKey, baseUrl: OPENROUTER_BASE_URL, model: resolvedModel, system, messages, tools });
    throw Object.assign(new Error('no assistant provider configured'), { statusCode: 501, expose: true });
  }

  function dispatchStream({ system, systemStatic, messages, tools, resolvedModel }) {
    if (provider === 'anthropic') return streamAnthropic({ apiKey, baseUrl, model: resolvedModel, system, systemStatic, messages, tools });
    if (provider === 'openai') return streamOpenAI({ apiKey, baseUrl, model: resolvedModel, system, messages, tools });
    if (provider === 'gemini') return streamGemini({ apiKey, baseUrl, model: resolvedModel, system, messages, tools });
    if (provider === 'ollama') return streamOpenAI({ apiKey: '', baseUrl: `${baseUrl}/v1`, model: resolvedModel, system, messages, tools });
    if (provider === 'openrouter') return streamOpenAI({ apiKey, baseUrl: OPENROUTER_BASE_URL, model: resolvedModel, system, messages, tools });
    throw Object.assign(new Error('no assistant provider configured'), { statusCode: 501, expose: true });
  }

  // Never uses tools and has no multi-turn loop — unwraps the canonical
  // Message dispatch() now always returns back down to the plain string this
  // caller has always expected, keeping send()'s own contract uniform for
  // every caller rather than special-casing inside the adapters.
  async function explainText({ text, kind }) {
    const system = SYSTEM_PROMPTS[kind] || DEFAULT_SYSTEM_PROMPT;
    const resolvedModel = model || DEFAULT_MODELS[provider];
    const reply = await dispatch({ system, messages: [textMessage('user', text)], resolvedModel });
    return extractText(reply);
  }

  // `messages` in and the returned Message are both the canonical shape from
  // lib/assistantMessages.js — routes/assistant.js's runChatLoop is the only
  // caller and operates on that shape directly.
  async function chat({ messages, system, systemStatic, tools }) {
    const resolvedModel = model || DEFAULT_MODELS[provider];
    return dispatch({ system, systemStatic, messages, tools, resolvedModel });
  }

  // Yields the discriminated {type:'text_delta'|'tool_use', ...} event shape
  // each provider adapter's stream() produces, not raw text tokens.
  function chatStream({ messages, system, systemStatic, tools }) {
    const resolvedModel = model || DEFAULT_MODELS[provider];
    return dispatchStream({ system, systemStatic, messages, tools, resolvedModel });
  }

  return { enabled, provider, model: resolvedModelName, explainText, chat, chatStream };
}
