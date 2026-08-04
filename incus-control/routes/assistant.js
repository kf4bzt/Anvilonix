import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';

const MAX_TEXT_LENGTH = 12000;

export function assistantRoutes({ resolveAssistant }) {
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

  return router;
}
