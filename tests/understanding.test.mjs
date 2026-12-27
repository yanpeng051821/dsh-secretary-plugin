import test from 'node:test';
import assert from 'node:assert/strict';
import { CognitiveStore } from '../src/store.mjs';
import { SecretaryRunner } from '../src/runner.mjs';
import { Sources } from '../src/sources.mjs';
import { readContext } from '../src/context.mjs';

const day = '2026-11-10T08:00:00.000Z';
const evidence = seq => [{ sourceId: 's', seq }];
const message = (seq, text) => ({ seq, type: 'user/message', time: day, data: { source: { kind: 'user' }, content: text } });
const create = (id, type, title, seq) => ({ type: 'object.create', object: { id, type, title, certainty: 'unresolved', evidence: evidence(seq) } });
const first = [create('soak', 'task', '100 MB/s 三场景长稳', 0), create('investigation', 'issue', '吞吐波动排查', 0)];
const endings = [
  ['correction', '这一直是长稳排障，不是另一个项目。', '归属本次长稳，未独立立项'],
  ['transition', '从今天起，排查独立立项，另交跨实例对比报告。', '从今天起独立立项'],
];

for (const [kind, clarification, reason] of endings) test(`two readings preserve the investigation and express ${kind}`, async t => {
  const store = new CognitiveStore(':memory:');
  const src = new Sources({}, [message(0, '长稳中吞吐波动，开始排查。')]);
  store.commit({ expectedRevision: 0, operations: [
    { type: 'source.add', source: { kind: 'demo', id: 's', locator: 'demo', title: 'Two readings' } },
    { type: 'settings.update', patch: { consent: true, provider: 'fixture', model: 'fixture' } },
  ] });
  // Scripted Kit output tests persistence, not the reasoning ability of a live model.
  const runner = new SecretaryRunner(store, src, async ({ batch }) => {
    const changes = [{ type: 'object.update', id: 'investigation', patch: { fields: { summary: reason }, certainty: 'observation', evidence: evidence(1) },
      change: { kind, reason: batch.skeleton.users[0].text, effectiveAt: kind === 'transition' ? day : null } }];
    if (kind === 'transition') changes.push(create('cross-instance', 'task', '跨实例对比', 1));
    changes.push({ type: 'relation.put', relation: { id: 'origin', from: 'investigation', to: kind === 'transition' ? 'cross-instance' : 'soak',
      kind: kind === 'transition' ? 'led_to' : 'belongs_to', basis: reason, evidence: evidence(1) } });
    return { summary: '按新证据更新', operations: batch.from ? changes : first };
  });
  t.after(async () => { await runner.dispose(); store.close(); });
  await runner.process('s');
  const then = store.read();
  src.demoEvents.push(message(1, clarification));
  await runner.process('s');
  assert.equal(store.read().sources.s.cursor, 1);
  assert.equal(store.read().objects.investigation.certainty, 'observation');
  assert.equal(Object.keys(store.read().objects).length, kind === 'transition' ? 3 : 2);
  assert.equal(store.snapshot(then.revision).objects.investigation.certainty, 'unresolved');
  const history = store.understandingHistory('investigation').items;
  const item = history.find(row => row.kind === kind);
  assert.ok(item);
  assert.equal(item.reason, clarification);
  assert.equal(item.effectiveAt, kind === 'transition' ? day : null);
  assert.deepEqual(item.before.evidence, evidence(0));
  assert.deepEqual(item.evidence, evidence(1));
  assert.equal((await src.evidence(store.read().sources.s, item.evidence[0].seq)).text, clarification);
  assert.equal(history[0].revision, store.read().revision);
  const audit = (objectId, offset) => store.understandingHistory(objectId, offset, then.revision);
  const old = readContext(then, 's', { kind: 'history', objectId: 'investigation' }, audit);
  assert.equal(old.items.length, 1);
  assert.equal(old.items[0].kind, 'created');
  assert.doesNotMatch(JSON.stringify(old), /归属本次长稳，未独立立项|从今天起独立立项/);
  await runner.process('s');
  assert.equal(store.understandingHistory('investigation').total, history.length);
});

test('an archived pre-upgrade object shows unclassified historical entries without inventing a correction', t => {
  const s = new CognitiveStore(':memory:'); t.after(() => s.close());
  s.commit({ expectedRevision: 0, summary: '已复核的长稳样本', operations: [{ type: 'object.create', object: { id: 'sample', type: 'task', title: '历史长稳' } }] });
  // Reproduce a pre-journal database while retaining the original v1 commit/snapshot.
  s.db.exec("DELETE FROM understanding_targets; DELETE FROM understanding_changes; UPDATE understanding_meta SET legacy_revision=1");
  const prior = s.understandingHistory('sample');
  assert.equal(prior.total, 1);
  assert.equal(prior.items[0].kind, 'legacy');
  assert.equal(prior.items[0].reason, '已复核的长稳样本');
  assert.equal(prior.items[0].effectiveAt, null);
  assert.equal(s.read().revision, 1);
});

test('important changes require a reason; routine evidence accumulates; failed batches leave no journal rows', t => {
  const s = new CognitiveStore(':memory:'); t.after(() => s.close());
  s.commit({ expectedRevision: 0, operations: [{ type: 'source.add', source: { id: 's', kind: 'demo', title: 'S', locator: 's' } }] });
  const apply = (seq, ops) => s.applyBatch({ sourceId: 's', expectedRevision: s.read().revision, cursor: seq, fingerprint: `fp${seq}`, requestId: `req${seq}`, summary: 'test', operations: ops });
  apply(0, [create('insight', 'insight', '排查经验', 0)]);
  const patch = { certainty: 'observation', evidence: evidence(1) };
  assert.throws(() => apply(1, [{ type: 'object.update', id: 'insight', patch }]), /变更性质/);
  assert.throws(() => apply(1, [{ type: 'object.update', id: 'insight', patch, change: { kind: 'transition', reason: '' } }]));
  assert.equal(s.understandingHistory('insight').total, 1);
  apply(1, [{ type: 'object.update', id: 'insight', patch: { status: 'active', evidence: evidence(1) } }]);
  assert.deepEqual(s.read().objects.insight.evidence, [...evidence(0), ...evidence(1)]);
  assert.deepEqual(s.understandingHistory('insight').items[0].evidence, evidence(1));
  const earlier = s.read();
  assert.throws(() => apply(2, [create('orphan', 'event', '不应留下', 2), create('insight', 'task', '重复 ID', 2)]));
  assert.deepEqual(s.read(), earlier);
  assert.equal(s.understandingHistory('orphan').total, 0);
});

test('a new ID matching a protected identity needs review, without precluding genuinely distinct namesakes', async t => {
  const s = new CognitiveStore(':memory:');
  s.commit({ expectedRevision: 0, operations: [
    { type: 'source.add', source: { id: 's', kind: 'demo', title: '记录', locator: 's' } },
    { type: 'settings.update', patch: { consent: true, provider: 'fixture', model: 'fixture' } },
    create('original', 'run', '周一  长稳', 0),
  ] });
  const runner = new SecretaryRunner(s, new Sources({}, [message(0, '确有同名的另一轮运行')]), async () => ({
    summary: '新增第二轮', operations: [create('another', 'run', '周一 长稳', 0)],
  }));
  t.after(async () => { await runner.dispose(); s.close(); });
  assert.equal((await runner.process('s')).status, 'review');
  assert.ok(!s.read().objects.another);
  const proposal = Object.values(s.read().proposals)[0];
  assert.match(proposal.reason, /周一|original/);
  await runner.accept(proposal.id, s.read().revision);
  assert.equal(s.understandingHistory('another').items[0].approvedProposalId, proposal.id);
  assert.equal(Object.keys(s.read().objects).length, 2);
});

test('the history retains field-level differences even when the summary is unchanged', t => {
  const s = new CognitiveStore(':memory:'); t.after(() => s.close());
  s.commit({ expectedRevision: 0, operations: [{ type: 'object.create', object: { id: 'job', type: 'run', title: '采样', fields: { summary: '稳定性', rate: 100 } } }] });
  s.commit({ expectedRevision: 1, operations: [{ type: 'object.update', id: 'job', patch: { fields: { rate: 200 } } }] });
  const [r] = s.understandingHistory('job').items;
  assert.deepEqual(r.differences, [{ key: 'fields.rate', before: 100, after: 200 }]);
});
