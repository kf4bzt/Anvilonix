import { Router } from 'express';
import { builtinTemplates } from '../lib/templates.js';
import { validateTemplate } from '../lib/templateSchema.js';
const handle = fn => (req, res, next) => Promise.resolve(fn(req, res)).catch(next);

export function templateRoutes({ getTemplateStore, requireAuth, requireOperator }) {
  const router = Router();
  router.use('/api/templates', requireAuth);
  router.use('/api/templates-meta', requireAuth);
  router.get('/api/templates', handle(async (req, res) => {
    let templates = [...builtinTemplates, ...await getTemplateStore.list()];
    const { category, tag, difficulty } = req.query;
    if (category) templates = templates.filter(t => t.category === category);
    if (tag) templates = templates.filter(t => (t.tags || []).includes(tag));
    if (difficulty) templates = templates.filter(t => t.difficulty === difficulty);
    res.json(templates);
  }));
  const find = async id => builtinTemplates.find(t => t.id === id) || await getTemplateStore.get(id);
  router.get('/api/templates/:id/export', handle(async (req, res) => {
    const template = await find(req.params.id);
    if (!template) return res.status(404).json({ error: 'Template not found' });
    res.attachment(`${template.id}.json`).json(validateTemplate(template));
  }));
  router.get('/api/templates/:id', handle(async (req, res) => {
    const template = await find(req.params.id);
    if (!template) return res.status(404).json({ error: 'Template not found' });
    res.json(template);
  }));
  router.post('/api/templates', requireOperator, handle(async (req, res) => {
    const template = validateTemplate(req.body);
    if (builtinTemplates.some(t => t.id === template.id)) return res.status(409).json({ error: 'Built-in id already exists; choose a new id to import a variant' });
    res.status(201).json(await getTemplateStore.add(template));
  }));
  router.get('/api/templates-meta/categories', handle(async (req, res) => {
    const templates = [...builtinTemplates, ...await getTemplateStore.list()];
    res.json({ categories: [...new Set(templates.map(t => t.category))].sort(), tags: [...new Set(templates.flatMap(t => t.tags || []))].sort(), difficulties: [...new Set(templates.map(t => t.difficulty))].sort() });
  }));
  return router;
}
