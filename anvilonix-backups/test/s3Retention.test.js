import test from 'node:test';
import assert from 'node:assert/strict';
import { pruneS3Retention } from '../lib/s3Retention.js';

const DAY = 86400000, NOW = Date.parse('2026-11-30T12:00:00Z');
const at = d => new Date(NOW - d * DAY).toISOString();
const row = (id, ago, extra = {}) => ({ id, sourceId: 'src', instance: 'web', targetId: 't1', targetIdentity: 'tid', name: `backup-${id}`, key: `anvilonix/v1/src/web/backup-${id}/archive.tar.gz`, manifestKey: `anvilonix/v1/src/web/backup-${id}/manifest.json`, createdAt: at(ago), status: 'completed', scheduled: true, ...extra });

function fixture({ archives, runs = [], restores = [], failRemove } = {}) {
  const state = { archives: archives.map(r => ({ ...r })), removed: [] };
  const store = {
    listS3Archives: async () => state.archives.map(r => ({ ...r })),
    listRuns: async () => runs, listRestores: async () => restores,
    saveS3Archive: async e => { state.archives = state.archives.map(r => (r.id === e.id ? { ...e } : r)); },
    removeS3Archive: async id => { state.archives = state.archives.filter(r => r.id !== id); },
  };
  const storage = { remove: async key => { if (failRemove && key.includes(failRemove)) throw Error('S3 unavailable'); state.removed.push(key); } };
  return { state, store, storage };
}
const run = (f, retention) => pruneS3Retention({ store: f.store, storage: f.storage, sourceId: 'src', instance: 'web', targetId: 't1', targetIdentity: 'tid', retention, now: NOW, log: () => {} });

test('keepLast removes the oldest scheduled archives, manifest before archive', async () => {
  const f = fixture({ archives: [row('a', 1), row('b', 8), row('c', 15), row('d', 22)] });
  assert.deepEqual(await run(f, { keepLast: 2, keepDays: 0 }), ['backup-c', 'backup-d']);
  assert.deepEqual(f.state.archives.map(r => r.id), ['a', 'b']);
  assert.deepEqual(f.state.removed, [row('c', 15).manifestKey, row('c', 15).key, row('d', 22).manifestKey, row('d', 22).key]);
});

test('retention off (both zero) removes nothing', async () => {
  const f = fixture({ archives: [row('a', 1), row('b', 400)] });
  assert.deepEqual(await run(f, { keepLast: 0, keepDays: 0 }), []);
});

test('keepDays alone never removes the newest archive, even when every archive is old', async () => {
  const f = fixture({ archives: [row('a', 40), row('b', 47), row('c', 54)] });
  assert.deepEqual(await run(f, { keepLast: 0, keepDays: 30 }), ['backup-b', 'backup-c']);
  assert.deepEqual(f.state.archives.map(r => r.id), ['a']);
});

test('manual, other-destination, other-instance, volume, unfinished and paired archives are kept', async () => {
  const keep = [
    row('manual', 30, { scheduled: false }),
    row('other-target', 30, { targetId: 't2' }),
    row('moved-target', 30, { targetIdentity: 'old' }),
    row('other-instance', 30, { instance: 'db' }),
    row('volume', 30, { resourceKind: 'custom-volume' }),
    row('review', 30, { status: 'needs-review' }),
    row('paired', 30),
  ];
  const f = fixture({ archives: [row('new', 1), ...keep], runs: [{ id: 'r', pairedComponents: [{ archiveId: 'paired' }] }] });
  assert.deepEqual(await run(f, { keepLast: 1, keepDays: 0 }), []);
  assert.equal(f.state.archives.length, 8);
});

test('an archive a recovery is using is kept until the recovery ends', async () => {
  const archives = [row('a', 1), row('b', 8)];
  const restores = [{ status: 'running', sourceId: 'src', instance: 'web', backupName: 'backup-b' }];
  assert.deepEqual(await run(fixture({ archives, restores }), { keepLast: 1, keepDays: 0 }), []);
  assert.deepEqual(await run(fixture({ archives, restores: [{ ...restores[0], status: 'completed' }] }), { keepLast: 1, keepDays: 0 }), ['backup-b']);
});

test('an interrupted prune stays "deleting" and is finished on the next run', async () => {
  const f = fixture({ archives: [row('a', 1), row('b', 8)], failRemove: 'backup-b/archive' });
  await assert.rejects(run(f, { keepLast: 1, keepDays: 0 }), /S3 unavailable/);
  assert.equal(f.state.archives.find(r => r.id === 'b').status, 'deleting');
  f.storage.remove = async key => { f.state.removed.push(key); };
  assert.deepEqual(await run(f, { keepLast: 1, keepDays: 0 }), ['backup-b']);
  assert.deepEqual(f.state.archives.map(r => r.id), ['a']);
});
