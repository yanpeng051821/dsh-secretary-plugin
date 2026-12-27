import test from 'node:test';
import assert from 'node:assert/strict';
import { CognitiveStore, BATCH_LIMITS, segmentOperations } from '../src/store.mjs';
import { SecretaryRunner } from '../src/runner.mjs';

function store(t) {
  const s = new CognitiveStore(':memory:'); t.after(() => s.close());
  s.commit({ expectedRevision: 0, operations: [{ type: 'source.add', source: { id: 's1', kind: 'dsh', title: 't', locator: 'demo' }, primary: true }] });
  return s;
}
const obj = i => ({ type: 'object.create', object: { id: 'o' + i, type: 'task', title: 'T' + i, evidence: [{ sourceId: 's1', seq: 0 }] } });
const place = i => ({ type: 'placement.put', placement: { id: 'p' + i, sourceId: 's1', objectId: 'o' + i, parentId: null, order: i } });

test('segmentOperations keeps each segment within the delivery limits', () => {
  const ops = Array.from({ length: 500 }, (_, i) => obj(i));
  const segments = segmentOperations(ops);
  assert.ok(segments.length >= 2);
  assert.equal(segments.flat().length, 500);
  for (const seg of segments) {
    assert.ok(seg.length <= BATCH_LIMITS.operations);
    assert.ok(JSON.stringify(seg).length <= BATCH_LIMITS.characters);
  }
  assert.deepEqual(segmentOperations([]), []);
  assert.equal(segmentOperations([obj(0), place(0)]).length, 1);
});

test('a draft above one segment validates and commits atomically in one transaction', t => {
  const s = store(t), ops = [];
  for (let i = 0; i < 160; i++) ops.push(obj(i), place(i)); // 320 operations > 298
  assert.ok(ops.length > 298);
  const runner = new SecretaryRunner(s, null, null);
  runner.checkDraft({ sourceId: 's1', cursor: 0, summary: '超过单段', operations: ops }, s.read());
  const before = s.read().revision;
  const result = s.applyBatch({ sourceId: 's1', cursor: 0, fingerprint: 'fp', expectedRevision: before, requestId: 'big', summary: '超过单段', operations: ops });
  assert.equal(result.revision, before + 1);
  const state = s.read();
  assert.equal(Object.keys(state.objects).length, 160);
  assert.equal(state.sources.s1.cursor, 0);
});

test('a single oversized operation or an invalid tail still fails the whole draft', t => {
  const s = store(t), runner = new SecretaryRunner(s, null, null);
  const huge = { type: 'object.create', object: { id: 'huge', type: 'task', title: 'x'.repeat(1000), fields: { summary: 'y'.repeat(181000) }, evidence: [{ sourceId: 's1', seq: 0 }] } };
  assert.throws(() => segmentOperations([huge]), e => e.details?.rule === 'kit-size');
  const ops = [obj(0), place(0), obj(1), place(1,), obj(1)];
  assert.throws(() => runner.checkDraft({ sourceId: 's1', cursor: 0, summary: '重复', operations: ops }, s.read()));
  assert.equal(s.read().revision, 1, 'nothing was committed');
});
