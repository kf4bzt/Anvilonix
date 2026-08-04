// Factory that resolves ONE active provider (Anthropic, OpenAI, Gemini, or a
// local Ollama instance reached via the OpenAI-compatible module) at
// construction time, matching this codebase's established createXStore/
// createIncusClient factory pattern. kind-based system-prompt selection is
// provider-agnostic and lives here, not in any individual provider module.
import { send as sendAnthropic } from './assistantProviders/anthropic.js';
import { send as sendOpenAI } from './assistantProviders/openai.js';
import { send as sendGemini } from './assistantProviders/gemini.js';

const SYSTEM_PROMPTS = {
  log: 'You are helping a system administrator understand log output from Incus Control, a web-based management platform for Incus containers and virtual machines. Explain what the following log output means in plain language: what happened, whether it indicates a problem, and what (if anything) the administrator should look into. Be concise — a few sentences, not an essay.',
};
const DEFAULT_SYSTEM_PROMPT = 'You are helping a system administrator understand output from Incus Control, a web-based management platform for Incus containers and virtual machines. Explain the following in plain language, concisely.';

// Anthropic's model ID was already confirmed current as of the prior phase.
const DEFAULT_MODELS = {
  anthropic: 'claude-haiku-4-5-20251001',
  // UNVERIFIED placeholder — this plan could not confirm OpenAI's current model
  // catalog. Override via the Jarvis AI tab's model field if this has since changed/retired.
  openai: 'gpt-4o-mini',
  // UNVERIFIED placeholder — same caveat as openai, for Gemini's catalog.
  gemini: 'gemini-2.0-flash',
  // No universally-correct default exists for a self-hosted Ollama instance —
  // this depends entirely on what the operator has pulled locally. Almost
  // certainly needs a model override set explicitly (Jarvis AI tab) for a real deployment.
  ollama: 'llama3.1',
};

function requiredCredentialPresent(provider, apiKey, baseUrl) {
  if (provider === 'ollama') return !!baseUrl;
  if (provider === 'anthropic' || provider === 'openai' || provider === 'gemini') return !!apiKey;
  return false;
}

export function createAssistant({ provider, apiKey, baseUrl, model } = {}) {
  const enabled = requiredCredentialPresent(provider, apiKey, baseUrl);
  async function explainText({ text, kind }) {
    const system = SYSTEM_PROMPTS[kind] || DEFAULT_SYSTEM_PROMPT;
    const resolvedModel = model || DEFAULT_MODELS[provider];
    if (provider === 'anthropic') return sendAnthropic({ apiKey, baseUrl, model: resolvedModel, system, text });
    if (provider === 'openai') return sendOpenAI({ apiKey, baseUrl, model: resolvedModel, system, text });
    if (provider === 'gemini') return sendGemini({ apiKey, baseUrl, model: resolvedModel, system, text });
    if (provider === 'ollama') return sendOpenAI({ apiKey: '', baseUrl: `${baseUrl}/v1`, model: resolvedModel, system, text });
    throw Object.assign(new Error('no assistant provider configured'), { statusCode: 501, expose: true });
  }
  return { enabled, explainText };
}
