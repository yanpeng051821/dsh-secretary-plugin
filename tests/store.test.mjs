import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CognitiveStore } from '../src/store.mjs';
import { DatabaseSync } from 'node:sqlite';

function setup(t) { const s = new CognitiveStore(':memory:'); t.after(() => s.close()); change(s, [{ type: 'source.add', source: { id: 's1', kind: 'demo', title: 'Synthetic', locator: 'demo' } }]); return s; }
const change = (s, operations, rest = {}) => s.commit({ expectedRevision: s.read().revision, operations, ...rest });
const object = { type: 'object.create', object: { id: 'task', type: 'task', title: 'Long stability', evidence: [{ sourceId: 's1', seq: 0 }] } };
const place = (id, parentId = null) => ({ type: 'placement.put', placement: { id, sourceId: 's1', objectId: 'task', parentId } });

test('one object, multiple entries; edits reflected without second graph write', t => {
  const s = setup(t); change(s, [object, place('p1'), place('p2')]);
  change(s, [{ type: 'object.update', id: 'task', patch: { status: 'running' } }]);
  const state = s.read(); assert.equal(Object.keys(state.objects).length, 1);
  assert.deepEqual(Object.values(state.placements).map(p => state.objects[p.objectId].status), ['running', 'running']);
  change(s, [{ type: 'placement.remove', id: 'p1' }]); assert.equal(s.read().objects.task.status, 'running');
});
test('invalid batch rolls back every object and placement; cycle rejected', t => {
  const s = setup(t), revision = s.read().revision;
  assert.throws(() => change(s, [object, place('p1', 'absent')]), { code: 'missing' });
  assert.equal(s.read().revision, revision); assert.deepEqual(s.read().objects, {});
  assert.throws(() => change(s, [object, place('p1', 'p2'), place('p2', 'p1')]), { code: 'cycle' });
});
test('optimistic concurrency and idempotency are distinct', t => {
  const s = setup(t), input = { expectedRevision: 1, requestId: 'same', summary: 'create', operations: [object] };
  s.commit(input); assert.equal(s.commit(input).replayed, true);
  assert.throws(() => s.commit({ ...input, summary: 'different' }), { code: 'idempotency' });
  assert.throws(() => s.commit({ ...input, requestId: 'stale' }), { code: 'conflict' });
});
test('human corrections protected; checkpoint and content commit together', t => {
  const s = setup(t); change(s, [object]);
  const batch = { sourceId: 's1', cursor: 1, fingerprint: 'abc', expectedRevision: s.read().revision, requestId: 'batch', summary: 'update', operations: [{ type: 'object.update', id: 'task', patch: { status: 'done', evidence: [{ sourceId: 's1', seq: 1 }] } }] };
  assert.throws(() => s.applyBatch(batch), { code: 'protected' }); assert.equal(s.read().sources.s1.cursor, -1);
  change(s, [{ type: 'object.update', id: 'task', patch: { protected: false } }]);
  s.applyBatch({ ...batch, expectedRevision: s.read().revision }); assert.equal(s.read().sources.s1.cursor, 1); assert.equal(s.read().objects.task.status, 'done');
});
test('organization move does not rewrite semantic relationship; no cross-session reparent', t => {
  const s = setup(t); change(s, [object, place('p1'), place('p2'), { type: 'relation.put', relation: { id: 'r1', from: 'task', to: 'task', kind: 'references', basis: 'explicit test', evidence: [] } }]);
  const before = s.read().relations; change(s, [place('p2', 'p1')]); assert.deepEqual(s.read().relations, before);
  change(s, [{ type: 'source.add', source: { id: 's2', kind: 'demo', title: 'Other', locator: 'other' } }, { type: 'placement.put', placement: { id: 'other', sourceId: 's2', objectId: 'task', basis: 'Explicitly continuing the same task' } }]);
  assert.throws(() => change(s, [place('p2', 'other')]), { code: 'invalid' });
});
test('committed state and audit survive restart', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cognition-test-'));
  try { let s = new CognitiveStore(join(dir, 'c.sqlite')); change(s, [{ type: 'source.add', source: { id: 's1', kind: 'demo', title: 'Test', locator: 'demo' } }, object]); s.close(); s = new CognitiveStore(join(dir, 'c.sqlite')); assert.equal(s.read().objects.task.title, 'Long stability'); assert.equal(s.history().length, 1); s.close(); } finally { rmSync(dir, { recursive: true }); }
});
test('layout, collapsed state and unrelated fields survive a semantic edit', t => {
  const s = setup(t); change(s, [object, { type: 'placement.put', placement: { ...place('p').placement, collapsed: true, position: { x: 250, y: 50 } } }]);
  const before = s.read().placements.p; change(s, [{ type: 'object.update', id: 'task', patch: { title: 'Revised task' } }]);
  assert.deepEqual(s.read().placements.p, before);
});
test('cross-session reference requires basis and shared edits leave organization independent', t => {
  const s = setup(t); change(s, [object, place('p'), { type: 'source.add', source: { id: 's2', title: 'Second', kind: 'demo', locator: 'second' } }]);
  const ref = { type: 'placement.put', placement: { id: 'ref', sourceId: 's2', objectId: 'task' } };
  assert.throws(() => change(s, [ref]), { code: 'invalid' });
  change(s, [{ ...ref, placement: { ...ref.placement, basis: 'Explicit continuation of same task' } }]);
  const before = s.read().placements.ref;
  change(s, [{ type: 'object.update', id: 'task', patch: { title: 'Shared revision' } }]);
  assert.equal(s.read().objects[s.read().placements.ref.objectId].title, 'Shared revision'); assert.deepEqual(s.read().placements.ref, before);
});
test('unknown storage version is refused without silently migrating it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'cognition-schema-')), path = join(dir, 'c.sqlite');
  try { let store = new CognitiveStore(path); store.close(); let db = new DatabaseSync(path); const state = JSON.parse(db.prepare('SELECT json FROM state').get().json); state.schemaVersion = 99; db.prepare('UPDATE state SET json=?').run(JSON.stringify(state)); db.close(); assert.throws(() => new CognitiveStore(path), { code: 'schema' }); db = new DatabaseSync(path); assert.equal(JSON.parse(db.prepare('SELECT json FROM state').get().json).schemaVersion, 99); db.close(); } finally { rmSync(dir, { recursive: true }); }
});
