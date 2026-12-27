import test from 'node:test';
import assert from 'node:assert/strict';
import { CognitiveStore } from '../src/store.mjs';
import { runFullBuild } from '../src/full-build.mjs';

// Minimal cold-build rig with one tool receipt between two user turns.
function rig() {
  const store = new CognitiveStore(':memory:');
  store.commit({ expectedRevision: 0, operations: [{ type: 'source.add',
    source: { id: 'test', kind: 'dsh', title: 'Test', locator: 'imported-test' }, primary: true }] });
  const rows = ['先做甲', '回执正文', '后来改乙'];
  const target = { cursor: 2, fingerprint: 'snapshot' };
  const sources = {
    async tail() { return target; },
    async validate() {},
    async fullUserPage(s, { seq: i }, n) {
      const seq = i === 0 ? 0 : 2;
      return { next: { seq: seq + 1, part: 0 }, done: seq === 2,
        items: [{ seq, part: 0, complete: true, text: rows[seq] }],
        directory: i === 1 ? [{ seq: 1, type: 'tool-result', hint: 'config-readback' }] : [] };
    },
    async evidence(s, seq) { return { seq, text: rows[seq] }; },
  };
  return { store, sources, sourceId: 'test', target, rows };
}

test('fill receives a bounded evidence catalogue and published objects carry evidence labels', async t => {
  const r = rig(); t.after(() => r.store.close());
  let seen;
  const ask = async ({ stage, input, read, readUsers }) => {
    if (stage === 'briefing') return null;
    if (stage === 'timeline') return { items: (await readUsers(1)).items.map(u => ({ title: u.text, refs: [u.seq] })) };
    if (stage === 'skeleton') return { tasks: [{ id: 't', title: '任务', summary: '目标', refs: [0, 2] }] };
    if (stage === 'fill') {
      seen = input.evidenceCatalog;
      assert.ok(Array.isArray(seen) && seen.length === 1, 'catalogue reaches fill');
      assert.equal(seen[0].task, 't');
      assert.deepEqual(seen[0].items, [{ seq: 1, kind: 'record', hint: 'config-readback', afterUser: 0 }]);
      assert.ok(!JSON.stringify(seen).includes('回执正文'), 'no bodies in the catalogue');
      await read('record', [1]);
      return { facts: [{ id: 'f', type: 'artifact', title: '产物', summary: '记录', taskId: 't', ownerRefs: [0, 1], refs: [1], certainty: 'observation' }], links: [] };
    }
    return { note: '已复核', remove: [], tasks: [], facts: [], links: [] };
  };
  const job = await runFullBuild({ ...r, ask });
  assert.equal(job.revision, 2);
  const o = r.store.read().objects.f;
  assert.ok(Array.isArray(o.fields.evidenceKinds), 'evidence labels are published with the object');
  assert.deepEqual(o.fields.evidenceKinds, [{ seq: 1, kind: 'tool-result' }]);
  const task = r.store.read().objects.t;
  assert.ok(task.fields.evidenceKinds.some(x => x.kind === 'user-quote'));
});
