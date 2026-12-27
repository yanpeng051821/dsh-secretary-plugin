import test from 'node:test';
import assert from 'node:assert/strict';
import { CognitiveStore } from '../src/store.mjs';
import { Sources } from '../src/sources.mjs';
import { SecretaryRunner } from '../src/runner.mjs';
import { hierarchicalBatch } from '../src/hierarchical-context.mjs';

const user = (seq, text) => ({ seq, type: 'user/message', data: { source: { kind: 'user' }, content: text } });
const reply = (seq, text) => ({ seq, type: 'assistant/message', data: { message: { content: text } } });
const tool = seq => ({ seq, type: 'tool/call', data: { name: 'sample', arguments: 'private_args', callId: `private_id_${seq}` } });
function setup(t, rows, size, generate) {
  const store = new CognitiveStore(':memory:');
  const sources = new Sources({}, rows);
  store.commit({ expectedRevision: 0, operations: [
    { type: 'source.add', source: { id: 's', title: 'Fixture', kind: 'demo', locator: 'demo' } },
    { type: 'settings.update', patch: { consent: true, provider: 'mock', model: 'mock', batchSize: size } },
  ] });
  const runner = new SecretaryRunner(store, sources, generate);
  t.after(async () => { await runner.dispose(); store.close(); });
  return { store, sources, runner };
}
test('a committed range exposes every user once, with indexed replies and lazy tool bodies', async t => {
  const rows = Array.from({ length: 24 }, (_, i) => [user(i * 3, `intent_${i}_end`), reply(i * 3 + 1, `PRIVATE_REPLY_${i}`), tool(i * 3 + 2)]).flat();
  const { runner, store } = setup(t, rows, 24, async ({ batch, readEvidence, readCognition }) => {
    assert.equal(batch.skeleton.users.length, 24);
    assert.equal(batch.skeleton.assistant.at(-1).userSeq, 69);
    const wire = JSON.stringify(batch);
    assert.doesNotMatch(wire, /PRIVATE_REPLY_|private_args|private_id_/);
    assert.equal(wire.split('intent_23_end').length, 2);
    assert.equal(batch.evidence.total, 24);
    assert.ok(batch.evidence.candidates.length < 24);
    assert.ok(batch.evidence.candidates.some(row => row.seq === 71));
    const later = readCognition({ kind: 'batch_evidence', userSeq: 69 });
    assert.deepEqual(later.items.map(row => row.seq), [71]);
    assert.doesNotMatch(JSON.stringify(later), /private_id_|private_args/);
    assert.match((await readEvidence(70)).text, /PRIVATE_REPLY_23/);
    return { summary: 'Examined', operations: [] };
  });
  await runner.process('s');
  assert.equal(store.read().sources.s.cursor, 71);
});
test('a full job resumes its frozen target after a failure; preview cannot advance it', async t => {
  let failOnce = true;
  const { runner, store, sources } = setup(t, [user(0, 'a'), reply(1, 'a response'), user(2, 'b')], 1, async () => {
    if (failOnce) { failOnce = false; throw Object.assign(Error('fixture'), { code: 'model-request' }); }
    return { summary: 'Examined', operations: [] };
  });
  const original = await runner.startHistory('s');
  await assert.rejects(runner.process('s'), { code: 'model-request' });
  sources.demoEvents.push(user(3, 'new'));
  const plan = await runner.plan('s');
  assert.deepEqual([plan.batches[0].from, plan.batches[0].to], [0, 1]);
  assert.equal(store.read().sources.s.cursor, -1);
  await runner.start('s', { mode: 'full' });
  await runner.running.get('s')?.promise;
  await runner.tick();
  assert.equal(store.read().sources.s.cursor, 2);
  assert.equal(store.readHistoryJob('s').id, original.id);
  await runner.start('s', { mode: 'incremental' });
  await runner.running.get('s')?.promise;
  assert.equal(store.read().sources.s.cursor, 3);
});
test('legacy workspaces can change startup settings without editing their old snapshots', t => {
  const { store } = setup(t, [], 1);
  const state = store.read();
  delete state.settings.startMode; delete state.settings.autoStart;
  store.db.prepare('UPDATE state SET json=?').run(JSON.stringify(state));
  store.commit({ expectedRevision: state.revision, operations: [{ type: 'settings.update', patch: { startMode: 'full', autoStart: false } }] });
  assert.equal(store.read().settings.startMode, 'full');
});
test('one manual incremental batch stays one batch even with legacy automatic tracking', async t => {
  const { store, runner } = setup(t, [user(0, 'first'), user(1, 'second')], 1, async () => ({ summary: 'Reviewed', operations: [] }));
  store.commit({ expectedRevision: store.read().revision, actor: 'user', operations: [
    { type: 'settings.update', patch: { automatic: true } }, { type: 'source.update', id: 's', patch: { tracking: true } },
  ] });
  await runner.start('s', { mode: 'incremental' });
  await runner.running.get('s')?.promise;
  await runner.tick();
  assert.equal(store.read().sources.s.cursor, 0);
  assert.equal(store.read().sources.s.tracking, true);
});
test('an empty projection stays empty', () => assert.equal(hierarchicalBatch(null), null));

test('handoff carries bounded prior user intent, never as new evidence or prior reply text', async t => {
  const rows = [user(0,'switch to the new instance'), reply(1,'private reply'), user(2,'keep the old setup intact'),
    user(3,'read back parameters')];
  const { sources,store } = setup(t, rows, 2);
  const source = store.read().sources.s, first = await sources.batch(source,2);
  const next = hierarchicalBatch(await sources.batch({ ...source, cursor:first.to, fingerprint:first.fingerprint },2));
  assert.deepEqual(next.handoff.users.map(u=>u.seq),[0,2]);
  assert.deepEqual(next.skeleton.users.map(u=>u.seq),[3]);
  assert.doesNotMatch(JSON.stringify(next.handoff),/private reply/);
  assert.equal(hierarchicalBatch(first).handoff,undefined);
});
