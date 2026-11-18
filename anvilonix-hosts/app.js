// Anvilonix Hosts API. Its only client is the Anvilonix Dashboard, which authenticates with
// a shared bearer token and enforces the administrator role itself.
import express from 'express';
import { createHash, timingSafeEqual, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { keyscan as realKeyscan, setupScript, validAddress, validPort } from './lib/sshKeys.js';
import { validConnection, validMember } from './lib/inventory.js';

const version = JSON.parse(readFileSync(fileURLToPath(new URL('./package.json', import.meta.url)), 'utf8')).version;
const digest = (v) => createHash('sha256').update(String(v)).digest();
const USER = /^[A-Za-z0-9][A-Za-z0-9_.@-]{0,127}$/;
const SCAN_REVIEW_MS = 10 * 60 * 1000;

const fail = (status, message) => Object.assign(new Error(message), { status, expose: true });
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const userOf = (req) => (typeof req.body?.user === 'string' && USER.test(req.body.user) ? req.body.user : null);

export function createApp({ token, key, inventory, scanner, runs, updater, sourceAddress = null, runnerInstance = null, keyscanFn = realKeyscan, clock = Date.now }) {
  if (typeof token !== 'string' || token.length < 32) throw new Error('HOSTS_TOKEN must contain at least 32 characters');
  const expected = digest(`Bearer ${token}`);
  // Host keys fetched by a key scan wait here until an administrator confirms one.
  const keyReviews = new Map();

  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '16kb' }));
  app.get('/healthz', (_req, res) => res.json({ ok: true, app: 'anvilonix-hosts', version }));

  app.use('/api', (req, res, next) => {
    if (!timingSafeEqual(digest(req.get('authorization') || ''), expected)) return res.status(401).json({ error: 'Unauthorized' });
    next();
  });

  app.get('/api/key', (_req, res) => {
    res.json({ publicKey: key.publicKey, fingerprint: key.fingerprint, sourceAddress, instance: runnerInstance, setupScript: setupScript(key.publicKey, sourceAddress) });
  });

  app.get('/api/hosts', wrap(async (_req, res) => {
    const [hosts, results] = await Promise.all([inventory.list(), scanner.results()]);
    res.json({
      hosts: hosts.map(({ hostKey, ...h }) => ({ ...h, hostKey: { type: hostKey.type, fingerprint: hostKey.fingerprint } })),
      results,
      scanning: runs.busy(),
      activeRun: runs.active(),
    });
  }));

  // Step one of adding a host: fetch its host keys for review. Nothing is saved yet.
  app.post('/api/keyscan', wrap(async (req, res) => {
    const { address, port = 22 } = req.body || {};
    if (!validAddress(address) || !validPort(port)) throw fail(400, 'Enter a host name or IP address and a port from 1 to 65535');
    const keys = await keyscanFn(address, port);
    for (const [id, review] of keyReviews) if (review.expires <= clock()) keyReviews.delete(id);
    const reviewId = randomUUID();
    keyReviews.set(reviewId, { address, port, keys, expires: clock() + SCAN_REVIEW_MS });
    res.json({ reviewId, address, port, keys: keys.map(({ type, fingerprint }) => ({ type, fingerprint })) });
  }));

  // Step two: pin the key the administrator confirmed, by fingerprint, to a member.
  app.put('/api/hosts/:connection/:member', wrap(async (req, res) => {
    const { connection, member } = req.params;
    if (!validConnection(connection) || !validMember(member)) throw fail(400, 'Invalid connection or member');
    const { reviewId, fingerprint } = req.body || {};
    const review = typeof reviewId === 'string' ? keyReviews.get(reviewId) : null;
    if (!review || review.expires <= clock()) throw fail(409, 'The host key review expired. Scan the host key again.');
    const hostKey = review.keys.find((k) => k.fingerprint === fingerprint);
    if (!hostKey) throw fail(400, 'Choose one of the scanned host keys');
    keyReviews.delete(reviewId);
    const saved = await inventory.put({ connection, member, address: review.address, port: review.port, hostKey, pinnedAt: new Date(clock()).toISOString(), pinnedBy: userOf(req) });
    res.json({ ...saved, hostKey: { type: saved.hostKey.type, fingerprint: saved.hostKey.fingerprint } });
  }));

  app.delete('/api/hosts/:connection/:member', wrap(async (req, res) => {
    const { connection, member } = req.params;
    if (!validConnection(connection) || !validMember(member)) throw fail(400, 'Invalid connection or member');
    if (!(await inventory.remove(connection, member))) throw fail(404, 'That host is not set up');
    await scanner.forget(connection, member);
    res.json({ ok: true });
  }));

  // Runs the read-only scan and answers when it finishes (a few minutes at most).
  app.post('/api/scan', wrap(async (req, res) => {
    const { connection, member } = req.body || {};
    if ((connection !== undefined && !validConnection(connection)) || (member !== undefined && (!connection || !validMember(member)))) throw fail(400, 'Invalid connection or member');
    const { run, results } = await scanner.scan({ connection, member, user: userOf(req) });
    res.json({ run, results });
  }));

  // Rolling OS update: the plan to review, then a start pinned to that review's revision.
  const skipList = (v) => (v === undefined || v === '' ? [] : String(v).split(','));
  // The same plan-then-start flow for both kinds: a rolling OS update and an Incus upgrade.
  for (const kind of ['os-update', 'incus-upgrade']) {
    app.get(`/api/plans/${kind}`, wrap(async (req, res) => res.json(await updater.plan(String(req.query.connection || ''), { kind, skip: skipList(req.query.skip) }))));
    app.post(`/api/runs/${kind}`, wrap(async (req, res) => {
      const { connection, revision, skip = [] } = req.body || {};
      if (!validConnection(connection) || typeof revision !== 'string') throw fail(400, 'A connection and the reviewed revision are required');
      res.status(202).json(await updater.start({ kind, connection, revision, skip, user: userOf(req) }));
    }));
  }

  app.get('/api/runs', wrap(async (_req, res) => res.json(await runs.list())));
  app.get('/api/runs/:id', wrap(async (req, res) => {
    const run = await runs.get(req.params.id);
    if (!run) throw fail(404, 'No such run');
    res.json({ run, progress: await updater.progress(run) });
  }));
  app.get('/api/runs/:id/output', wrap(async (req, res) => {
    const out = await runs.output(req.params.id, Number.parseInt(req.query.offset, 10) || 0);
    if (!out) throw fail(404, 'No such run');
    res.json(out);
  }));
  app.post('/api/runs/:id/stop', wrap(async (req, res) => {
    const active = runs.active();
    if (active?.id === req.params.id && active.kind !== 'os-update') throw fail(409, 'Only OS update runs can be stopped between hosts. An Incus upgrade runs on every member at once.');
    res.json(await runs.requestStop(req.params.id));
  }));
  app.get('/api/runs/:id/log', wrap(async (req, res) => {
    const log = await runs.log(req.params.id);
    if (log === null) throw fail(404, 'No log for that run');
    res.type('text/plain').send(log);
  }));

  app.use((err, _req, res, _next) => {
    const status = [400, 404, 409, 502].includes(err.status) ? err.status : 500;
    res.status(status).json({ error: status === 500 ? 'Internal error' : err.message });
  });
  return app;
}
