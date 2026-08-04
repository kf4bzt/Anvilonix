import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';

const MAX_TEXT_LENGTH = 12000;

export function assistantRoutes({ getAssistantApiKey, explainText }) {
  const router = Router();

  router.get('/api/assistant/status', (_req, res) => {
    res.json({ enabled: !!getAssistantApiKey() });
  });

  router.post('/api/assistant/explain', asyncHandler(async (req, res) => {
    if (!getAssistantApiKey()) return res.status(501).json({ error: 'log explanation requires ANTHROPIC_API_KEY' });
    const { text, kind } = req.body || {};
    if (!text || typeof text !== 'string') return res.status(400).json({ error: 'text is required' });
    // Truncate rather than reject an oversized paste — a partial explanation is
    // more useful than a hard failure, and this is just a basic cost/abuse guardrail.
    const bounded = text.length > MAX_TEXT_LENGTH ? text.slice(0, MAX_TEXT_LENGTH) : text;
    const explanation = await explainText({ apiKey: getAssistantApiKey(), text: bounded, kind });
    res.json({ explanation });
  }));

  return router;
}
