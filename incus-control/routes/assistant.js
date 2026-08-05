import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';

const MAX_TEXT_LENGTH = 12000;
const MAX_CONVERSATION_LENGTH = 16000;
const JARVIS_PERSONA = 'You are Jarvis, the assistant built into Incus Control, a web-based management platform for Incus containers and virtual machines. Answer questions about the infrastructure using the snapshot data provided below. You are strictly read-only: you can explain, summarize, and answer questions about current state, but you must never claim to have performed, or offer to perform, an action — only a human administrator can act. Be concise and specific.';

function boundMessages(messages) {
  const bounded = [...messages];
  let total = bounded.reduce((sum, m) => sum + (m.content || '').length, 0);
  let trimmed = false;
  while (total > MAX_CONVERSATION_LENGTH && bounded.length > 1) {
    const removed = bounded.shift();
    total -= (removed.content || '').length;
    trimmed = true;
  }
  return { bounded, trimmed };
}

export function assistantRoutes({ resolveAssistant, buildSnapshot }) {
  const router = Router();

  router.get('/api/assistant/status', asyncHandler(async (_req, res) => {
    res.json({ enabled: (await resolveAssistant()).enabled });
  }));

  router.post('/api/assistant/explain', asyncHandler(async (req, res) => {
    const assistant = await resolveAssistant();
    if (!assistant.enabled) return res.status(501).json({ error: 'log explanation requires an assistant provider to be configured in the Jarvis AI tab (Operations Center)' });
    const { text, kind } = req.body || {};
    if (!text || typeof text !== 'string') return res.status(400).json({ error: 'text is required' });
    // Truncate rather than reject an oversized paste — a partial explanation is
    // more useful than a hard failure, and this is just a basic cost/abuse guardrail.
    // Keep the TAIL, not the head: for logs, the triggering error and most recent
    // output are almost always at the end, so dropping the head keeps the relevant part.
    const bounded = text.length > MAX_TEXT_LENGTH ? text.slice(-MAX_TEXT_LENGTH) : text;
    const explanation = await assistant.explainText({ text: bounded, kind });
    res.json({ explanation, truncated: text.length > MAX_TEXT_LENGTH });
  }));

  router.post('/api/assistant/chat', asyncHandler(async (req, res) => {
    const assistant = await resolveAssistant();
    if (!assistant.enabled) return res.status(501).json({ error: 'chat requires an assistant provider to be configured in the Jarvis AI tab (Operations Center)' });
    let { messages } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) return res.status(400).json({ error: 'messages is required' });
    // Only user/assistant roles are valid provider input (e.g. the Anthropic Messages API
    // rejects any other role). The client may accumulate stray role:'system' notices (trim
    // notice, error notice) in its resent conversation history — filter those out here so a
    // bad role never reaches a provider, regardless of what the client sends.
    messages = messages.filter((m) => m && (m.role === 'user' || m.role === 'assistant'));
    if (messages.length === 0) return res.status(400).json({ error: 'messages is required' });
    const snapshot = await buildSnapshot();
    const system = `${JARVIS_PERSONA}\n\n${snapshot}`;
    const { bounded, trimmed } = boundMessages(messages);
    const reply = await assistant.chat({ messages: bounded, system });
    res.json({ reply, trimmed });
  }));

  return router;
}
