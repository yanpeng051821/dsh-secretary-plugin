import test from 'node:test';
import assert from 'node:assert/strict';
import { CognitiveStore } from '../src/store.mjs';
import { sessionSources, sessionSourceId } from '../src/model.mjs';

const change = (store, operations, actor = 'user') => store.commit({ expectedRevision: store.read().revision, operations, actor });
function setup(t) {
  const store = new CognitiveStore(':memory:'); t.after(() => store.close());
  change(store, [
    { type: 'source.add', source: { id: 'main', title: 'Main session', kind: 'demo', locator: 'main' } },
    { type: 'source.add', source: { id: 'evidence', title: 'Evidence archive', kind: 'archive', locator: 'archive', archiveHash: 'a'.repeat(64) } },
    { type: 'object.create', object: { id: 'task', title: 'Real task', type: 'task', evidence: [{ sourceId: 'evidence', seq: 0 }] } },
  ]);
  return store;
}
test('evidence archive belongs to a session without rewriting evidence or becoming another session', t => {
  const store = setup(t), before = store.read();
  change(store, [{ type: 'source.update', id: 'evidence', patch: { parentSourceId: 'main' } }]);
  const after = store.read();
  assert.deepEqual(after.objects, before.objects);
  assert.equal(after.sources.evidence.locator, before.sources.evidence.locator);
  assert.deepEqual(sessionSources(after).map(s => s.id), ['main']);
  assert.equal(sessionSourceId(after, 'evidence'), 'main');
  assert.throws(() => change(store, [{ type: 'source.remove', id: 'evidence' }]), { code: 'referenced' });
  assert.throws(() => change(store, [{ type: 'source.remove', id: 'main' }]), { code: 'referenced' });
});
test('evidence association rejects cycles, non-archives and existing session organizations', t => {
  const store = setup(t);
  for (const [id, parentSourceId] of [['evidence', 'evidence'], ['evidence', 'missing'], ['main', 'evidence']]) {
    assert.throws(() => change(store, [{ type: 'source.update', id, patch: { parentSourceId } }]));
  }
  change(store, [{ type: 'placement.put', placement: { id: 'p', sourceId: 'evidence', objectId: 'task' } }]);
  assert.throws(() => change(store, [{ type: 'source.update', id: 'evidence', patch: { parentSourceId: 'main' } }]), { code: 'invalid' });
});
test('explicit removal is reference-checked, atomic, audited and unavailable to secretary', t => {
  const store = setup(t);
  change(store, [
    { type: 'placement.put', placement: { id: 'p', sourceId: 'main', objectId: 'task' } },
    { type: 'relation.put', relation: { id: 'r', from: 'task', to: 'task', kind: 'references', basis: 'fixture' } },
  ]);
  const before = store.read();
  assert.throws(() => change(store, [{ type: 'object.remove', id: 'task' }]), { code: 'referenced' });
  assert.throws(() => change(store, [{ type: 'source.remove', id: 'main' }]), { code: 'referenced' });
  assert.throws(() => change(store, [{ type: 'object.remove', id: 'task' }], 'secretary'), { code: 'forbidden' });
  assert.deepEqual(store.read(), before);
  change(store, [
    { type: 'placement.remove', id: 'p' }, { type: 'relation.remove', id: 'r' },
    { type: 'object.remove', id: 'task' }, { type: 'source.remove', id: 'evidence' },
  ]);
  assert.deepEqual(store.read().objects, {});
  assert.equal(store.read().revision, before.revision + 1);
  assert.deepEqual(store.snapshot(before.revision).objects, before.objects);
});
