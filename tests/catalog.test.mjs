import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SecretaryCatalog } from '../src/catalog.mjs';
import { CognitiveStore } from '../src/store.mjs';

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'secretary-catalog-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}
const session = (id, kind = 'dsh') => ({ id, kind, title: `Synthetic ${id}`, locator: id });
const add = source => ({ type: 'source.add', source });
const change = (store, operations) => store.commit({ expectedRevision: store.read().revision, operations });
test('fresh catalog is empty; creation isolates settings, objects and history across restart', t => {
  const directory = fixture(t);
  let catalog = new SecretaryCatalog(directory);
  assert.equal(catalog.list().length, 0);
  const a = catalog.create({ name: 'Alpha', sources: [session('a')], settings: { model: 'model-a', provider: 'provider-a' } });
  const b = catalog.create({ name: 'Beta', sources: [session('b')] });
  const store = catalog.get(a.id).store;
  store.commit({ expectedRevision: store.read().revision, summary: 'Local edit', operations: [{ type: 'object.create', object: { id: 'same-id', type: 'task', title: 'Only Alpha' } }] });
  assert.equal(catalog.get(b.id).store.read().objects['same-id'], undefined);
  assert.equal(catalog.get(b.id).store.read().settings.model, '');
  assert.equal(store.read().settings.consent, false);
  assert.equal(store.read().settings.startMode, 'incremental');
  catalog.close();
  catalog = new SecretaryCatalog(directory);
  assert.equal(catalog.list().length, 2);
  assert.equal(catalog.get(a.id).store.read().objects['same-id'].title, 'Only Alpha');
  assert.equal(catalog.get(b.id).store.history().length, 1);
  assert.throws(() => catalog.get('../../cognition'), /秘书不存在/);
  catalog.close();
});
test('legacy workspace is adopted once without losing objects, history or settings', t => {
  const directory = fixture(t);
  const old = new CognitiveStore(join(directory, 'cognition.sqlite'));
  old.commit({ expectedRevision: 0, summary: 'Original import', operations: [{ type: 'object.create', object: { id: 'old', type: 'task', title: 'Long stability' } }] });
  old.close();
  let catalog = new SecretaryCatalog(directory);
  assert.equal(catalog.list()[0].name, '长稳测试秘书');
  assert.equal(catalog.get('legacy').store.read().objects.old.title, 'Long stability');
  assert.equal(catalog.get('legacy').store.history().at(-1).summary, 'Original import');
  const revision = catalog.get('legacy').store.read().revision;
  catalog.close();
  catalog = new SecretaryCatalog(directory);
  assert.equal(catalog.list().length, 1);
  assert.equal(catalog.get('legacy').store.read().revision, revision);
  catalog.close();
});
test('invalid creations leave no card; retries are idempotent and metadata is versioned', t => {
  const catalog = new SecretaryCatalog(fixture(t));
  assert.throws(() => catalog.create({}));
  assert.throws(() => catalog.create({ name: '', settings: {} }));
  assert.throws(() => catalog.create({ name: 'Invalid', sources: [session('s')], settings: { batchSize: 0 } }));
  for (const sources of [[], [session('a'), session('b')], [session('raw', 'codebuddy')], [session('demo', 'demo')], [null]]) {
    assert.throws(() => catalog.create({ name: 'Invalid', sources }), { code: 'invalid' });
  }
  assert.equal(catalog.list().length, 0);
  const payload = { name: 'Original', requestId: 'create-1', sources: [{ id: 's1', kind: 'dsh', title: 'Session', locator: 'session-1' }] };
  const first = catalog.create(payload);
  assert.equal(catalog.create(payload).id, first.id);
  assert.throws(() => catalog.create({ ...payload, name: 'Different' }), /request id/);
  const store = catalog.get(first.id).store;
  store.commit({ expectedRevision: 1, summary: 'Rename', operations: [{ type: 'profile.update', patch: { name: 'Renamed' } }] });
  assert.equal(catalog.list()[0].name, 'Renamed');
  assert.equal(store.snapshot(1).profile.name, 'Original');
  assert.throws(() => store.snapshot(999), /version/);
  assert.throws(() => store.commit({ expectedRevision: 2, actor: 'secretary', operations: [{ type: 'profile.update', patch: { name: 'Denied' } }] }), /user-owned/);
  catalog.close();
});

test('single primary survives raw store reopen; archive attachments cannot be promoted', t => {
  const d = fixture(t), catalog = new SecretaryCatalog(d);
  const { id } = catalog.create({ name: 'Primary', sources: [session('main')] }), path = catalog.path(id);
  catalog.close();
  const store = new CognitiveStore(path); t.after(() => store.close());
  const archive = { ...session('e', 'archive'), archiveHash: 'a'.repeat(64) };
  change(store, [add(archive), { type: 'source.update', id: 'e', patch: { parentSourceId: 'main' } }]);
  const before = store.read();
  for (const ops of [[add(session('other'))], [add(session('raw', 'codebuddy'))], [add(session('synthetic', 'demo'))],
    [add({ ...archive, id: 'standalone' })], [{ type: 'source.update', id: 'e', patch: { parentSourceId: null } }],
    [{ type: 'source.remove', id: 'e' }, { type: 'source.remove', id: 'main' }]]) {
    assert.throws(() => change(store, ops), { code: 'single-primary' });
    assert.deepEqual(store.read(), before);
  }
  change(store, [add({ ...archive, id: 'extra', parentSourceId: 'main' })]);
  assert.equal(store.read().sources.extra.parentSourceId, 'main');
});

test('legacy multi-session catalog remains editable without gaining another session or rewriting history', t => {
  const d = fixture(t), old = new CognitiveStore(join(d, 'cognition.sqlite'));
  change(old, [add(session('a')), add(session('b', 'codebuddy')), add({ ...session('e', 'archive'), archiveHash: 'a'.repeat(64), parentSourceId: 'a' })]);
  const original = old.read(); old.close();
  const catalog = new SecretaryCatalog(d); t.after(() => catalog.close());
  const store = catalog.get('legacy').store;
  assert.deepEqual(catalog.summary('legacy').sources.map(s => s.id), ['a', 'b']);
  change(store, [{ type: 'source.update', id: 'b', patch: { title: 'Historical raw' } }]);
  for (const ops of [[add(session('third'))], [{ type: 'source.update', id: 'e', patch: { parentSourceId: null } }]]) {
    assert.throws(() => change(store, ops), { code: 'single-primary' });
  }
  assert.deepEqual(store.snapshot(1), original);
  assert.deepEqual(store.read().sources.e, original.sources.e);
});
