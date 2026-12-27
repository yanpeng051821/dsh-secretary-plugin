import test from 'node:test';
import assert from 'node:assert/strict';
import { CognitiveStore } from '../src/store.mjs';
import { runFullBuild } from '../src/full-build.mjs';
import { runIncrementalBuild } from '../src/full-build-incremental.mjs';
import { withScenario, scenarioProfile, genericProfile, registerScenarioProfile } from '../src/scenario-extractors.mjs';
import { evidenceStrength, versionRelationOps, deriveVersionLinks } from '../src/full-build-derived.mjs';

const artifact = (id, title, summary, refs = [1]) => ({ id, type: 'artifact', title, fields: { summary }, refs });

test('scenario profiles are isolated per run, not a shared global', async () => {
  const other = registerScenarioProfile({ id: 'wiring-test', receiptHint: () => 'custom', runtimeGroups: () => [], conditionHints: [] });
  assert.equal(scenarioProfile(), genericProfile);
  const a = withScenario('wiring-test', async () => {
    await Promise.resolve();
    return scenarioProfile();
  });
  const b = withScenario('generic', () => scenarioProfile());
  assert.equal((await a).id, 'wiring-test');
  assert.equal(b.id, 'generic');
  assert.equal(scenarioProfile(), genericProfile);
  assert.equal(other.id, 'wiring-test');
  assert.throws(() => withScenario('missing', () => {}), /unknown/);
});

test('evidence strength is deterministic from source class', () => {
  const graph = { objects: {
    a: { id: 'a', evidence: [{ seq: 1 }, { seq: 2 }, { seq: 3 }, { seq: 4 }, { seq: 9 }] },
  } };
  const s = evidenceStrength(graph, { userSeqs: [1], directory: [
    { seq: 2, type: 'assistant' }, { seq: 3, type: 'tool-call' }, { seq: 4, type: 'tool-result' }] });
  assert.deepEqual(s.a, [
    { seq: 1, strength: 'user-statement' }, { seq: 2, strength: 'assistant-claim' },
    { seq: 3, strength: 'call-attempt' }, { seq: 4, strength: 'tool-result' }, { seq: 9, strength: 'unknown' },
  ]);
});

test('version chains accept file-shaped receipts without a path', () => {
  const graph = { tasks: [], facts: [
    artifact('v1', 'report.md 初版', '写入 /work/report.md', [1]),
    artifact('v2', 'report.md 修订', '更新 /work/report.md', [5]),
  ], links: [] };
  const receipts = [{ seq: 1, file: 'report.md' }, { seq: 5, file: 'report.md' }];
  const links = deriveVersionLinks(graph, receipts);
  assert.equal(links.length, 1);
  assert.equal(links[0].kind, 'revises');
  assert.deepEqual(versionRelationOps(graph, receipts, 's', [1, 5]).length, 1);
});

// Rig with a local index view so image hints can be computed.
function rig() {
  const store = new CognitiveStore(':memory:');
  store.commit({ expectedRevision: 0, operations: [{ type: 'source.add',
    source: { id: 'test', kind: 'dsh', title: 'Test', locator: 'imported-test' }, primary: true }] });
  const rows = ['先看 @image#1:shot.png 再决定', '回执正文', '后来改了'];
  const target = { cursor: 2, fingerprint: 'snapshot' };
  const sources = {
    async tail() { return target; }, async validate() {},
    async fullUserPage(s, { seq: i }) {
      const seq = i === 0 ? 0 : 2;
      return { next: { seq: seq + 1, part: 0 }, done: seq === 2,
        items: [{ seq, part: 0, complete: true, text: rows[seq] }],
        directory: i === 1 ? [{ seq: 1, type: 'tool-result', hint: 'config-readback' }] : [] };
    },
    async evidence(s, seq) { return { seq, text: rows[seq] }; },
    index: { withSource: async (s, op) => op({ get: seq => ({ message: { text: rows[seq] ?? '' } }) }) },
  };
  return { store, sources, sourceId: 'test', target, rows };
}

test('image hints, catalog and strength reach the draft and published objects', async t => {
  const r = rig(); t.after(() => r.store.close());
  const seen = {};
  const ask = async turn => {
    seen[turn.stage] = turn.input;
    if (turn.stage === 'briefing') return null;
    if (turn.stage === 'timeline') return { items: (await turn.readUsers(1)).items.map(u => ({ title: u.text, refs: [u.seq] })) };
    if (turn.stage === 'skeleton') return { tasks: [{ id: 't', title: '任务', summary: '目标', refs: [0, 2] }] };
    if (turn.stage === 'fill') {
      return await turn.fallback({ rule: 'invalid-draft', attempts: 2, reason: '重复拒稿' });
    }
    return { note: '已复核', remove: [], tasks: [], facts: [], links: [] };
  };
  const job = await runFullBuild({ ...r, ask });
  assert.deepEqual(seen.fill.imageHints, [{ seq: 0, count: 2 }], 'image mention is surfaced, body is not read');
  assert.ok(Array.isArray(seen.fill.evidenceCatalog));
  assert.ok(Array.isArray(seen.review.evidenceCatalog), 'catalogue reaches review too');
  assert.equal(job.status, 'finished');
  const objects = Object.values(r.store.read().objects);
  assert.ok(objects.every(o => Array.isArray(o.fields.evidenceStrength)), 'every object carries strength');
  assert.ok(objects.some(o => o.fields.evidenceStrength.some(x => x.strength === 'user-statement')));
  assert.equal(job.deferredWork, undefined, 'minimal fallback has no dropped rows to defer');
});

test('deferred work is recorded on a salvaged fallback and visible to incremental input', async t => {
  const r = rig(); t.after(() => r.store.close());
  let incrementalInput = null;
  // Reuse a published incremental store: deferredWork is read from full_build_work.
  const ask = async turn => { incrementalInput = turn.input; return turn.validate({ note: '增量', facts: [], links: [], tasks: [], revisions: [] }); };
  r.store.db.exec('CREATE TABLE IF NOT EXISTS full_build_work(source TEXT PRIMARY KEY, generation INTEGER NOT NULL, json TEXT NOT NULL)');
  r.store.db.prepare('INSERT INTO full_build_work VALUES(?,0,?)').run('test', JSON.stringify({
    userSeqs: [0, 2], directory: [{ seq: 1, type: 'tool-result' }],
    deferredWork: [{ stage: 'fill', rule: 'draft-bindings', dropped: ['facts: 2 行'] }],
  }));
  r.store.commit({ expectedRevision: 1, actor: 'secretary', summary: 'initial', operations: [
    { type: 'object.create', object: { id: 't', type: 'task', title: '任务', fields: { summary: 'x' }, evidence: [{ sourceId: 'test', seq: 0 }] } },
    { type: 'placement.put', placement: { id: 'node-t', sourceId: 'test', objectId: 't', parentId: null, order: 0 } },
  ] });
  r.store.commit({ expectedRevision: 2, actor: 'system', summary: 'checkpoint',
    operations: [{ type: 'source.update', id: 'test', patch: { cursor: 2, fingerprint: 'fp2' } }] });
  const sources = { ...r.sources, tail: async () => ({ cursor: 4, fingerprint: 'fp4' }),
    fullUserPage: async (s, pos) => ({ items: pos.seq === 3 ? [{ seq: 3, part: 0, complete: true, text: '新消息' }] : [],
      directory: [], next: { seq: pos.seq + 1, part: 0 }, done: pos.seq >= 3 }) };
  await runIncrementalBuild({ store: r.store, sources, sourceId: 'test', ask });
  assert.deepEqual(incrementalInput.deferredWork, [{ stage: 'fill', rule: 'draft-bindings', dropped: ['facts: 2 行'] }]);
});
