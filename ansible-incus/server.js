import express from 'express';

export function createApp({ configPath }) {
  const app = express();
  app.locals.configPath = configPath;
  app.use(express.json());
  app.get('/healthz', (_req, res) => res.json({ status: 'ok' }));
  return app;
}

// Started only when run directly (not under test).
if (import.meta.url === `file://${process.argv[1]}`) {
  const app = createApp({ configPath: process.env.CONFIG_PATH || 'config.json' });
  const port = process.env.PORT || 8080;
  app.listen(port, () => console.log(`ansible-control-panel listening on ${port}`));
}
