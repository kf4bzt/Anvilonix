import { Router } from 'express';
import { asyncHandler } from '../lib/asyncHandler.js';
import { requireRole } from '../auth/auth.js';
import { encryptSecret, decryptSecret } from '../lib/secretBox.js';
import { createAssistant } from '../lib/assistant.js';

const PROVIDERS = ['anthropic', 'openai', 'gemini', 'ollama'];
const NEEDS_CREDENTIAL = new Set(['anthropic', 'openai', 'gemini']);

export function assistantConfigRoutes({ getAssistantConfigStore, getBackupSecret, createAssistantFn = createAssistant }) {
  const router = Router();
  const admin = requireRole('admin');
  const needSecret = (res) => {
    if (!getBackupSecret()) { res.status(501).json({ error: 'Jarvis AI credentials require BACKUP_SECRET to be configured on the deployment' }); return false; }
    return true;
  };
  const publicShape = (cfg) => ({ provider: cfg.provider || '', baseUrl: cfg.baseUrl || '', model: cfg.model || '', hasCredential: !!cfg.credentialEnc });

  router.get('/api/assistant/config', admin, asyncHandler(async (_req, res) => {
    res.json(publicShape(await getAssistantConfigStore().getConfig()));
  }));

  router.put('/api/assistant/config', admin, asyncHandler(async (req, res) => {
    const { provider, apiKey, baseUrl, model } = req.body || {};
    if (provider !== '' && !PROVIDERS.includes(provider)) return res.status(400).json({ error: 'invalid provider' });
    const patch = { provider: provider || '', baseUrl: baseUrl || '', model: model || '' };
    if (apiKey) {
      if (!needSecret(res)) return;
      patch.credentialEnc = encryptSecret(apiKey, getBackupSecret());
    }
    const cfg = await getAssistantConfigStore().setConfig(patch);
    res.json({ ok: true, ...publicShape(cfg) });
  }));

  router.delete('/api/assistant/config', admin, asyncHandler(async (_req, res) => {
    await getAssistantConfigStore().clearConfig();
    res.json({ ok: true });
  }));

  router.post('/api/assistant/config/test', admin, asyncHandler(async (req, res) => {
    const { provider, apiKey, baseUrl, model } = req.body || {};
    if (!PROVIDERS.includes(provider)) return res.status(400).json({ error: 'invalid provider' });
    let effectiveApiKey = apiKey || '';
    if (!effectiveApiKey && NEEDS_CREDENTIAL.has(provider)) {
      const cfg = await getAssistantConfigStore().getConfig();
      if (cfg.provider === provider && cfg.credentialEnc) {
        if (!needSecret(res)) return;
        effectiveApiKey = decryptSecret(cfg.credentialEnc, getBackupSecret());
      } else {
        return res.status(400).json({ error: 'apiKey is required to test this provider' });
      }
    }
    const assistant = createAssistantFn({ provider, apiKey: effectiveApiKey, baseUrl: baseUrl || '', model: model || '' });
    try {
      await assistant.explainText({ text: 'This is a connectivity test from Incus Control.', kind: undefined });
      res.json({ ok: true });
    } catch (e) {
      res.json({ ok: false, error: e.expose ? e.message : 'connection test failed' });
    }
  }));

  return router;
}
