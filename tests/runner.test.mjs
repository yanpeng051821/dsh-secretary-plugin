import test from 'node:test';
import assert from 'node:assert/strict';
import { CognitiveStore } from '../src/store.mjs';
import { Sources } from '../src/sources.mjs';
import { SecretaryRunner } from '../src/runner.mjs';
import { demoEvents } from '../src/demo.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { modelSelection } from '../src/model-selection.mjs';

test('inherited model is resolved per batch, stable in flight, and never stored as override', async t => {
  const seen = [], { store, sources, runner } = setup(t, async ({ settings }) => { seen.push(settings); return { summary: 'No update', operations: [] }; });
  store.commit({ expectedRevision: store.read().revision, operations: [{ type: 'settings.update', patch: { provider: '', model: '', reasoningEffort: '' } }] });
  let current = { provider: 'host', model: 'first', reasoningEffort: 'high' };
  runner.resolveModel = settings => modelSelection({ agentDefaultModel: { currentSelection: () => current } }, settings);
  const active = runner.process('s'); current = { provider: 'host', model: 'second' }; await active;
  sources.demoEvents.push({ ...structuredClone(sources.demoEvents[0]), seq: 3 }); await runner.process('s');
  assert.equal(seen[0].model, 'first'); assert.equal(seen[0].reasoningEffort, 'high');
  assert.equal(seen[1].model, 'second'); assert.equal(seen[1].reasoningEffort, '');
  assert.equal(store.read().settings.model, '');
  store.commit({ expectedRevision: store.read().revision, operations: [{ type: 'settings.update', patch: { consent: false } }] });
  await assert.rejects(runner.process('s'), { code: 'configuration' });
});

function setup(t, generate) {
  const store = new CognitiveStore(':memory:');
  store.commit({ expectedRevision: 0, operations: [{ type: 'source.add', source: { id: 's', title: 'Synthetic', kind: 'demo', locator: 'demo' } }, { type: 'settings.update', patch: { consent: true, provider: 'test', model: 'test' } }] });
  const sources = new Sources({}, structuredClone(demoEvents));
  const runner = new SecretaryRunner(store, sources, generate);
  t.after(async () => { await runner.dispose(); store.close(); });
  return { store, sources, runner };
}
const draft = { summary: 'Extract requirement', operations: [{ type: 'object.create', object: { id: 'o', type: 'task', title: '100MB/s', evidence: [{ sourceId: 's', seq: 0 }] } }, { type: 'placement.put', placement: { id: 'p', sourceId: 's', objectId: 'o' } }] };
test('batch commits content and checkpoint, caught-up run creates no duplicate', async t => {
  let calls = 0; const { runner, store } = setup(t, async () => { calls++; return draft; });
  assert.equal((await runner.process('s')).status, 'committed'); assert.equal(store.read().sources.s.cursor, 2);
  assert.equal((await runner.process('s')).status, 'caught-up'); assert.equal(calls, 1); assert.equal(Object.keys(store.read().objects).length, 1);
  const revision = store.read().revision; await runner.process('s'); assert.equal(store.read().revision, revision);
});
test('source changed during model call cannot be committed', async t => {
  const { runner, store, sources } = setup(t, async () => { sources.demoEvents[0].data.content[0].text = 'changed mid-flight'; return draft; });
  await assert.rejects(runner.process('s'), { code: 'source-changed' });
  assert.equal(store.read().sources.s.cursor, -1); assert.deepEqual(store.read().objects, {});
  const record = store.readBatchRun('s');
  assert.equal(record.failure.stage, 'source-check');
  assert.ok(record.trace.some(row => row.stage === 'source-check' && row.code === 'source-changed'));
  assert.ok(!record.trace.some(row => row.stage === 'commit'));
});

test('audit distinguishes admission, read, rule rejection, and success without saving model output', async t => {
  let calls = 0;
  const { runner, store, sources } = setup(t, async ({ trace }) => {
    trace('evidence-read', 'passed', { seq: 0, transcript: 'must-not-persist' });
    if (!calls++) {
      const changed = structuredClone(draft);
      changed.operations[0].object.evidence[0].seq = 99;
      return changed;
    }
    return draft;
  });
  const configure = consent => store.commit({ expectedRevision: store.read().revision, operations: [{ type: 'settings.update', patch: { consent } }] });
  configure(false);
  await assert.rejects(runner.process('s'), { code: 'configuration' });
  assert.equal(store.readBatchRun('s').trace.at(-1).stage, 'admission');
  configure(true);
  const batch = sources.batch.bind(sources);
  sources.batch = async () => { throw Object.assign(Error('must-not-persist'), { code: 'index-corrupt' }); };
  await assert.rejects(runner.process('s'), { code: 'index-corrupt' });
  sources.batch = batch;
  await assert.rejects(runner.process('s'), { code: 'invalid-output' });
  const rejected = store.readBatchRun('s');
  assert.equal(rejected.trace.at(-1).code, 'evidence-scope');
  assert.equal(rejected.trace.at(-1).operation, 1);
  assert.equal(store.read().sources.s.cursor, -1);
  await runner.process('s');
  const recent = store.recentBatches('s');
  assert.deepEqual(recent.map(row => row.outcome), ['committed', 'failed', 'failed', 'failed']);
  assert.equal(new Set(recent.map(row => row.batchId)).size, 4);
  assert.equal(recent[0].trace.at(-1).cursor, 2);
  assert.equal(recent[0].trace.at(-1).revision, recent[0].revision);
  assert.doesNotMatch(JSON.stringify(recent), /must-not-persist|100MB\/s/);
});

test('audit records closed operation vocabularies without object identity or content', async t => {
  const relation = { type: 'relation.put', relation: { id: 'sensitive-relation-id', kind: 'uses_config', from: 'run', to: 'config',
    basis: 'sensitive basis', evidence: [{ sourceId: 's', seq: 0 }] } };
  const { runner, store } = setup(t, async ({ trace }) => {
    trace('stage', 'passed', { operation: 1, operations: 1, operationTypes: ['relation.put', 'unsafe.operation'],
      objectTypes: ['run', 'private-custom-type'], relationKinds: ['uses_config', 'private-relation'], transcript: 'sensitive body' });
    return { summary: 'No durable change', operations: [] };
  });
  await runner.process('s');
  const row = store.readBatchRun('s').trace.find(item => item.stage === 'stage');
  assert.deepEqual(row.operationTypes, ['relation.put']);
  assert.deepEqual(row.objectTypes, ['run', 'other']);
  assert.deepEqual(row.relationKinds, ['uses_config', 'other']);
  assert.doesNotMatch(JSON.stringify(row), /unsafe|private|sensitive/);
  assert.equal(relation.relation.id, 'sensitive-relation-id');
});

test('a missing map parent is diagnosed with the placement operation, not a generic graph error', async t => {
  const { runner, store } = setup(t, async () => ({
    summary: draft.summary, operations: [draft.operations[0],
      { type: 'placement.put', placement: { ...draft.operations[1].placement, parentId: 'missing-fixture-parent' } }],
  }));
  await assert.rejects(runner.process('s'), { code: 'missing' });
  const last = store.readBatchRun('s').trace.at(-1);
  assert.deepEqual([last.stage, last.code, last.operation], ['draft-check', 'placement-parent-missing', 2]);
  assert.equal(store.read().sources.s.cursor, -1);
  assert.doesNotMatch(JSON.stringify(last), /missing-fixture-parent/);
});
test('Kit operation failures retain a safe specific rule without object identity', async t => {
  const cases = [
    [{ type: 'object.create', object: { id: 'o', type: 'task', title: 'duplicate', evidence: [{ sourceId: 's', seq: 0 }] } }, 'object-exists'],
    [{ type: 'object.update', id: 'missing-sensitive-id', patch: { title: 'x', evidence: [{ sourceId: 's', seq: 0 }] } }, 'object-scope'],
    [{ type: 'object.update', id: 'o', patch: { title: 'x', evidence: [] } }, 'object-evidence'],
  ];
  for (const [operation, code] of cases) {
    const { runner, store } = setup(t, async () => ({ summary: 'Invalid operation', operations: [operation] }));
    store.commit({ expectedRevision: store.read().revision, operations: draft.operations });
    await assert.rejects(runner.process('s'));
    const row = store.readBatchRun('s').trace.at(-1);
    assert.equal(row.code, code);
    assert.equal(row.operation, 1);
    assert.doesNotMatch(JSON.stringify(row), /missing-sensitive-id|duplicate/);
  }
});
test('invalid protected changes are rejected, not stored as an approvable proposal', async t => {
  const { runner, store } = setup(t, async () => ({ summary: 'Invalid update', operations: [{ type: 'object.update', id: 'o', patch: { title: '', evidence: [{ sourceId: 's', seq: 1 }] } }] }));
  store.commit({ expectedRevision: store.read().revision, operations: draft.operations });
  await assert.rejects(runner.process('s'), { code: 'invalid' }); assert.equal(Object.keys(store.read().proposals).length, 0);
});
test('automatic tracking handles append and recovered interrupted status', async t => {
  let calls = 0;
  const { runner, store, sources } = setup(t, async () => { calls++; return { summary: 'Observed, no new identity', operations: [] }; });
  store.commit({ expectedRevision: store.read().revision, operations: [{ type: 'settings.update', patch: { automatic: true } }, { type: 'source.update', id: 's', patch: { tracking: true } }] });
  runner.update('s', { status: 'modeling' }); await runner.tick(); assert.equal(calls, 1);
  sources.demoEvents.push({ ...structuredClone(sources.demoEvents[0]), seq: 3 }); await runner.tick(); assert.equal(calls, 2); assert.equal(store.read().sources.s.cursor, 3);
  await runner.tick(); const revision = store.read().revision; await runner.tick(); assert.equal(store.read().revision, revision);
});
test('restart resumes persisted checkpoint without repeating modeled evidence', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'secretary-restart-')), file = join(dir, 'state.sqlite');
  let store, runner;
  try {
    store = new CognitiveStore(file);
    store.commit({ expectedRevision: 0, operations: [{ type: 'source.add', source: { id: 's', title: 'Restart fixture', kind: 'demo', locator: 'demo' } }, { type: 'settings.update', patch: { consent: true, provider: 'local', model: 'fixture' } }] });
    const events = structuredClone(demoEvents), sources = new Sources({}, events), seen = [];
    const generate = async ({ batch }) => { seen.push(batch.from); return { summary: 'Observed', operations: [] }; };
    runner = new SecretaryRunner(store, sources, generate); await runner.process('s'); await runner.dispose(); store.close();
    store = new CognitiveStore(file); runner = new SecretaryRunner(store, sources, generate);
    await runner.process('s'); assert.deepEqual(seen, [0]);
    events.push({ ...structuredClone(events[0]), seq: 3 }); await runner.process('s'); assert.deepEqual(seen, [0, 3]); assert.equal(store.read().sources.s.cursor, 3);
  } finally { await runner?.dispose(); store?.close(); rmSync(dir, { recursive: true }); }
});
test('model failure preserves checkpoint and error for retry', async t => {
  const { runner, store } = setup(t, async () => { throw new Error('model unavailable'); });
  await assert.rejects(runner.process('s')); assert.equal(store.read().sources.s.cursor, -1); assert.equal(store.read().sources.s.status, 'error');
});

test('malformed tool JSON and rejected drafts preserve the checkpoint with distinct diagnostics', async t => {
  for (const code of ['model-tool-json', 'draft-rejected']) {
    let calls = 0;
    const { runner, store } = setup(t, async () => {
      if (++calls === 1) return draft;
      throw Object.assign(new Error('raw error must not be copied into progress'), { code });
    });
    await runner.process('s');
    const source = store.read().sources.s;
    runner.sources.demoEvents.push({ ...structuredClone(runner.sources.demoEvents[0]), seq: 3 });
    await assert.rejects(runner.process('s'), { code });
    assert.equal(calls, code === 'model-tool-json' ? 4 : 2);
    assert.equal(store.read().sources.s.cursor, source.cursor);
    assert.deepEqual(Object.keys(store.read().objects), ['o']);
    const run = runner.coverage().s.batchRun;
    assert.equal(run.failure.code, code);
    assert.equal(run.attempts[0].code, code);
    assert.equal(run.attempts.length, code === 'model-tool-json' ? 3 : 1);
    assert.doesNotMatch(run.failure.message, /raw error/);
  }
});

test('output limit retries a smaller contiguous prefix and publishes the actual committed range', async t => {
  const seen = [];
  const { runner, store } = setup(t, async ({ batch, report }) => {
    seen.push([batch.from, batch.to]);
    report?.({ steps: 2, evidenceReads: 1 });
    if (seen.length === 1) throw Object.assign(new Error('output cap'), { code: 'model-output-limit' });
    return draft;
  });
  assert.equal((await runner.process('s')).status, 'committed');
  assert.deepEqual(seen, [[0, 2], [0, 0]]);
  assert.equal(store.read().sources.s.cursor, 0);
  const run = runner.coverage().s.batchRun;
  assert.equal(run.outcome, 'committed');
  assert.deepEqual(run.attempts.map(a => [a.from, a.to, a.code, a.steps]), [[0, 2, 'model-output-limit', 2], [0, 0, null, 2]]);
  assert.equal(run.operations, 2);
  assert.deepEqual(store.readBatchRun('s'), run);
});

test('a failed shortened retry retains the original checkpoint and never tries a third time', async t => {
  let calls = 0;
  const { runner, store } = setup(t, async () => {
    calls++;
    throw Object.assign(new Error('output cap'), { code: 'model-output-limit' });
  });
  await assert.rejects(runner.process('s'), { code: 'model-output-limit' });
  assert.equal(calls, 2);
  assert.equal(store.read().sources.s.cursor, -1);
  assert.equal(runner.coverage().s.batchRun.outcome, 'failed');
});
test('a dense prefix can shrink again after two output-limit stops, always starting at the unchanged checkpoint', async t=>{
  const ranges=[];
  const {runner,sources,store}=setup(t,async({batch})=>{
    ranges.push([batch.from,batch.to]);
    if(ranges.length<3)throw Object.assign(Error('out'),{code:'model-output-limit'});
    return draft;
  });
  sources.demoEvents=Array.from({length:18},(_,seq)=>({...structuredClone(demoEvents[0]),seq}));
  await runner.process('s'); assert.deepEqual(ranges,[[0,17],[0,8],[0,3]]); assert.equal(store.read().sources.s.cursor,3);
});
test('a no-submit tries one fresh generation on the verified same range', async t => {
  const seen = [];
  const { runner, store } = setup(t, async ({ batch, recovery }) => {
    seen.push([batch.from, batch.to, recovery]);
    if (seen.length === 1) throw Object.assign(new Error('No change set'), { code: 'model-no-submit' });
    return draft;
  });
  assert.equal((await runner.process('s')).status, 'committed');
  assert.deepEqual(seen, [[0, 2, undefined], [0, 2, 'model-no-submit']]);
  assert.equal(store.read().sources.s.cursor, 2);
});
test('two no-submit outcomes do not silently skip evidence', async t => {
  const { runner, store } = setup(t, async () => { throw Object.assign(new Error('No change set'), { code: 'model-no-submit' }); });
  await assert.rejects(runner.process('s'), { code: 'model-no-submit' });
  assert.equal(store.readBatchRun('s').attempts.length, 2);
  assert.equal(store.read().sources.s.cursor, -1);
});
test('timeout gets one fresh verified attempt, without changing the range or silently skipping a rejected draft', async t => {
  for (const outcome of ['recover','timeout','empty','rewrite','withdraw']) {
    const seen = [];
    const { runner, store, sources } = setup(t, async ({ batch, report, recovery, requireChanges }) => {
      seen.push([batch.from, batch.to, recovery]);
      if (seen.length === 1) {
        report({ rejectedSubmissions: 1 });
        if (outcome === 'rewrite') sources.demoEvents[0].data.content[0].text = 'replaced';
        if (outcome === 'withdraw') store.commit({expectedRevision:store.read().revision, operations:[{type:'settings.update',patch:{consent:false}}]});
      } else {
        assert.equal(requireChanges,true);
        if (outcome === 'recover') return draft;
        if (outcome === 'empty') return { summary:'Skip', operations:[] };
      }
      throw Object.assign(Error('deadline'),{code:'model-timeout'});
    });
    if (outcome === 'recover') assert.equal((await runner.process('s')).status,'committed');
    else if (outcome === 'withdraw') assert.equal((await runner.process('s')).status,'paused');
    else await assert.rejects(runner.process('s'),{code:{timeout:'model-timeout',empty:'draft-rejected',rewrite:'source-changed'}[outcome]});
    const retries = ['recover','timeout','empty'].includes(outcome);
    assert.deepEqual(seen, retries ? [[0,2,undefined],[0,2,'model-timeout']] : [[0,2,undefined]]);
    assert.equal(store.read().sources.s.cursor,outcome === 'recover' ? 2 : -1);
    assert.deepEqual(Object.keys(store.read().objects),outcome === 'recover' ? ['o'] : []);
  }
});
test('a context-limit retry checks the source and can use the same single record with smaller responses', async t => {
  const seen = [];
  const { runner, store, sources } = setup(t, async ({ batch, recovery }) => {
    seen.push([batch.from, batch.to, recovery]);
    if (seen.length === 1) throw Object.assign(new Error('Context cap'), { code: 'model-context-limit' });
    return draft;
  });
  sources.demoEvents.splice(1);
  assert.equal((await runner.process('s')).status, 'committed');
  assert.deepEqual(seen, [[0, 0, undefined], [0, 0, 'model-context-limit']]);
  assert.equal(store.read().sources.s.cursor, 0);
});
test('neither same-range nor shortened retry can replace a rejected draft with an empty submission', async t => {
  let calls = 0;
  const { runner, store } = setup(t, async ({ report, requireChanges }) => {
    if (++calls === 1) {
      report({ rejectedSubmissions: 1 });
      throw Object.assign(new Error('Bad provider arguments after validation failure'), { code: 'model-tool-json' });
    }
    assert.equal(requireChanges, true);
    return { summary: 'Skip', operations: [] };
  });
  await assert.rejects(runner.process('s'), { code: 'draft-rejected' });
  assert.equal(calls, 3);
  assert.equal(store.read().sources.s.cursor, -1);
});
test('same-range regeneration validates the failed prefix before sending again', async t => {
  let calls = 0;
  const { runner, store, sources } = setup(t, async () => {
    calls++;
    sources.demoEvents[0].data.content[0].text = 'rewritten';
    throw Object.assign(new Error('No draft'), { code: 'model-no-submit' });
  });
  await assert.rejects(runner.process('s'), { code: 'source-changed' });
  assert.equal(calls, 1);
  assert.equal(store.read().sources.s.cursor, -1);
});
test('malformed tool JSON changes submission channel before any shortening', async t => {
  let calls = 0;
  const { runner, store } = setup(t, async ({ report, submission }) => {
    report?.({ steps: ++calls });
    assert.equal(submission, calls === 2 || calls === 3 ? 'text' : 'tool');
    if (calls === 1) throw Object.assign(new Error('bad provider arguments'), { code: 'model-tool-json' });
    if (calls === 2) throw Object.assign(new Error('bad text draft'), { code: 'model-submit-json' });
    return calls === 3 ? draft : { summary: 'Reviewed remainder', operations: [] };
  });
  assert.equal((await runner.process('s')).status, 'committed');
  assert.equal(calls, 3);
  assert.equal(store.read().sources.s.cursor, 0);
  const run = runner.coverage().s.batchRun;
  assert.equal(run.outcome, 'committed');
  assert.deepEqual(run.attempts.map(a => [a.submission, a.code, a.steps, a.from, a.to]),
    [['tool', 'model-tool-json', 1, 0, 2], ['text', 'model-submit-json', 2, 0, 2], ['text', null, 3, 0, 0]]);
  assert.deepEqual(store.readBatchRun('s'), run);
  assert.equal((await runner.process('s')).status, 'committed');
  assert.equal(store.read().sources.s.cursor, 2);
});
test('a verified Kit rejection can recover once with the specific safe rule, never with an empty draft', async t => {
  const attempts = [];
  const { runner, store }=setup(t,async ({report,trace,retryRule,submission,requireChanges})=>{
    attempts.push([submission,requireChanges,retryRule]);
    if(attempts.length===1){
      report({rejectedSubmissions:1});
      trace('stage','failed',{code:'object-scope',operation:1});
      throw Object.assign(Error('not a valid object'),{code:'draft-rejected'});
    }
    return draft;
  });
  await runner.process('s');
  assert.deepEqual(attempts,[['tool',false,undefined],['text',true,'object-scope']]);
  assert.equal(store.read().sources.s.cursor,2);
});
test('malformed tool JSON stops after three failed generations without moving the checkpoint', async t => {
  let calls = 0;
  const { runner, store } = setup(t, async () => {
    calls++;
    throw Object.assign(new Error('bad provider arguments'), { code: 'model-tool-json' });
  });
  await assert.rejects(runner.process('s'), { code: 'model-tool-json' });
  assert.equal(calls, 3);
  assert.equal(store.read().sources.s.cursor, -1);
  assert.equal(runner.coverage().s.batchRun.outcome, 'failed');
  assert.equal(runner.coverage().s.batchRun.attempts.length, 3);
});
test('step exhaustion after an evidenced refusal retries the same range, not an empty or unbounded fallback', async t => {
  for (const disposition of ['correct', 'empty', 'no-refusal']) {
    const seen = [];
    const { runner, store } = setup(t, async ({ report, trace, batch, retryRule, requireChanges, submission }) => {
      seen.push([batch.from, batch.to, submission, retryRule, requireChanges]);
      if (seen.length === 1) {
        if (disposition !== 'no-refusal') {
          report({ rejectedSubmissions: 10, steps: 16 });
          trace('stage', 'failed', { code: 'object-evidence', operation: 1 });
        }
        throw Object.assign(Error('budget exhausted'), { code: 'model-step-limit' });
      }
      return disposition === 'correct' ? draft : { summary: 'Skip', operations: [] };
    });
    if (disposition === 'correct') await runner.process('s');
    else await assert.rejects(runner.process('s'), { code: disposition === 'empty' ? 'draft-rejected' : 'model-step-limit' });
    assert.deepEqual(seen[0], [0, 2, 'tool', undefined, false]);
    if (disposition !== 'no-refusal') assert.deepEqual(seen[1], [0, 2, 'text', 'object-evidence', true]);
    assert.ok(seen.length <= 3);
    assert.equal(store.read().sources.s.cursor, disposition === 'correct' ? 2 : -1);
  }
});
test('a final text-only submission failure gets one bounded same-range retry', async t => {
  let calls = 0;
  const seen = [];
  const { runner, store } = setup(t, async ({ batch, submission, requireChanges }) => {
    seen.push([batch.from, batch.to, submission, requireChanges]);
    if (++calls < 4) throw Object.assign(Error('malformed submission'), {
      code: calls === 1 ? 'model-tool-json' : 'model-submit-json' });
    return { summary: 'Continue remainder', operations: [] };
  });
  await runner.process('s');
  assert.deepEqual(seen, [[0, 2, 'tool', false], [0, 2, 'text', false], [0, 0, 'text', false], [0, 0, 'text', false]]);
  assert.equal(store.read().sources.s.cursor, 0);
  await runner.process('s');
  assert.equal(store.read().sources.s.cursor, 2);
});
test('a rejected text fallback can shrink once but cannot silently skip the rejected range', async t => {
  let calls = 0;
  const { runner, store } = setup(t, async ({ batch, requireChanges, report, submission }) => {
    switch (++calls) {
      case 1: throw Object.assign(new Error('bad provider arguments'), { code: 'model-tool-json' });
      case 2:
        assert.equal(submission, 'text');
        assert.equal(batch.to, 2);
        report({ rejectedSubmissions: 1 });
        throw Object.assign(new Error('bad draft'), { code: 'draft-rejected' });
      default:
        assert.equal(submission, 'text');
        assert.equal(batch.to, 0);
        assert.equal(requireChanges, true);
        return { summary: 'Skip', operations: [] };
    }
  });
  await assert.rejects(runner.process('s'), { code: 'draft-rejected' });
  assert.equal(calls, 3);
  assert.equal(store.read().sources.s.cursor, -1);
});
test('a retry is abandoned immediately when authorization is withdrawn', async t => {
  let calls = 0;
  const { runner, store } = setup(t, async () => {
    calls++;
    if (calls === 1) store.commit({ expectedRevision: store.read().revision, actor: 'user',
      operations: [{ type: 'settings.update', patch: { consent: false } }] });
    throw Object.assign(new Error('bad provider arguments'), { code: 'model-tool-json' });
  });
  assert.equal((await runner.process('s')).status, 'paused');
  assert.equal(calls, 1);
  assert.equal(runner.coverage().s.batchRun.outcome, 'paused');
});
test('authorization withdrawn during local indexing prevents the first model call', async t => {
  const { runner, store, sources } = setup(t, async () => assert.fail('must not send evidence'));
  const batch = sources.batch.bind(sources);
  sources.batch = async (...args) => {
    const selected = await batch(...args);
    store.commit({ expectedRevision: store.read().revision, actor: 'user',
      operations: [{ type: 'settings.update', patch: { consent: false } }] });
    return selected;
  };
  assert.equal((await runner.process('s')).status, 'paused');
  assert.equal(store.read().sources.s.cursor, -1);
  assert.equal(store.readBatchRun('s').attempts.length, 0);
});
test('an output limit never retries against a rewritten source', async t => {
  let calls = 0;
  const { runner, store, sources } = setup(t, async () => {
    calls++;
    sources.demoEvents[2].data.content[0].text = 'changed outside the shorter prefix';
    throw Object.assign(new Error('output cap'), { code: 'model-output-limit' });
  });
  await assert.rejects(runner.process('s'), { code: 'source-changed' });
  assert.equal(calls, 1);
  assert.equal(store.read().sources.s.cursor, -1);
  assert.equal(runner.coverage().s.batchRun.failure.code, 'source-changed');
});
test('concurrent human edit preserves proposal, approval is explicit', async t => {
  let release; const gate = new Promise(r => { release = r; });
  const { runner, store } = setup(t, async () => { await gate; return draft; });
  const active = runner.process('s'); await new Promise(r => setTimeout(r, 5));
  store.commit({ expectedRevision: store.read().revision, operations: [{ type: 'settings.update', patch: { rules: 'human edit' } }] }); release();
  assert.equal((await active).status, 'review'); assert.equal(store.read().sources.s.cursor, -1);
  const p = Object.values(store.read().proposals)[0]; await runner.accept(p.id, store.read().revision);
  assert.equal(store.read().sources.s.cursor, 2); assert.equal(store.read().proposals[p.id].status, 'accepted');
  const reviewTrace = store.recentBatches('s')[0].trace.filter(entry => entry.stage === 'review');
  assert.equal(reviewTrace[1].proposalId, p.id);
  assert.equal(reviewTrace[1].cursor, -1);
  assert.equal(reviewTrace.at(-1).code, 'accepted');
  assert.equal(reviewTrace.at(-1).cursor, 2);
});
test('cannot model unselected session or execute unsafe operations', async t => {
  const { runner, store } = setup(t, async () => ({ summary: 'bad', operations: [{ type: 'settings.update', patch: { consent: true } }] }));
  await assert.rejects(runner.process('other'), { code: 'missing' });
  await assert.rejects(runner.process('s'), { code: 'forbidden' }); assert.equal(store.read().sources.s.cursor, -1);
});
test('source rewrite refuses replay beyond existing checkpoint', async t => {
  const { runner, store, sources } = setup(t, async () => ({ summary: 'No durable value', operations: [] }));
  await runner.process('s'); sources.demoEvents[0].data.content[0].text = 'changed';
  await assert.rejects(runner.process('s'), { code: 'source-changed' }); assert.equal(store.read().sources.s.cursor, 2);
});
test('one in-flight batch per source and pause never advances progress', async t => {
  const { runner, store } = setup(t, ({ signal }) => new Promise((resolve, reject) => signal.addEventListener('abort', () => reject(new Error('abort')), { once: true })));
  const active = runner.process('s'); await new Promise(r => setTimeout(r, 5));
  assert.equal((await runner.process('s')).status, 'running'); await runner.pause('s'); await active;
  assert.equal(store.read().sources.s.cursor, -1); assert.equal(store.read().sources.s.status, 'paused');
});

test('context recovery reduces the input character budget without slicing a projected message or skipping its sequence', async t => {
  const text = 'x'.repeat(4200);
  const seen = [];
  const { runner, sources } = setup(t, async ({ batch }) => {
    seen.push([batch.from, batch.to, batch.skeleton.users.map(event => event.text.length)]);
    if (seen.length === 1) throw Object.assign(Error('Input exceeds window'), { code: 'model-context-limit' });
    return { summary: 'Examined', operations: [] };
  });
  sources.demoEvents = Array.from({ length: 6 }, (_, seq) => ({
    ...structuredClone(demoEvents[0]), seq, data: { ...demoEvents[0].data, content: [{ type: 'text', text }] },
  }));
  await runner.process('s');
  await runner.process('s');
  assert.deepEqual(seen, [[0, 5, [4200, 4200, 4200, 4200, 4200, 4200]], [0, 1, [4200, 4200]], [2, 5, [4200, 4200, 4200, 4200]]]);
});

test('a fresh batch finds open checks and can close only the item cited by new evidence', async t => {
  const ref = seq => [{ sourceId: 's', seq }];
  const config = 'Confirm applied parameters', rolling = 'Observe segment rotation';
  const { runner, store, sources } = setup(t, async ({ batch, context, readCognition, validateDraft }) => {
    if (batch.from === 0) return { summary: 'Open checks', operations: [{ type: 'object.create', object: {
      id: 'run', type: 'run', title: 'Trial', certainty: 'observation', fields: {
        verification: { status: 'pending', items: [config, rolling] },
      }, evidence: ref(0),
    } }] };
    assert.equal(context.unresolved.items[0].id, 'run');
    assert.equal(readCognition({ kind: 'objects', unresolved: true }).items[0].id, 'run');
    assert.match(readCognition({ kind: 'field', objectId: 'run', field: 'verification' }).text, /rotation/);
    const changes = (items, resolutions, seq) => ({ summary: 'Readback', operations: [
      { type: 'object.update', id: 'run', patch: { evidence: ref(seq), fields: {
        verification: { status: items.length ? 'pending' : 'resolved', items, resolutions },
      } } },
    ] });
    assert.throws(() => validateDraft(changes([], [{ item: config, seq: 3 }], 3)), { code: 'invalid-output' });
    assert.throws(() => validateDraft(changes([rolling], [{ item: config, seq: 0 }], 0)), { code: 'invalid-output' });
    assert.throws(() => validateDraft(changes([rolling], [{ item: config, seq: 3 }], 2)), { code: 'invalid-output' });
    return changes([rolling], [{ item: config, seq: 3 }], 3);
  });
  await runner.process('s');
  sources.demoEvents.push({ ...structuredClone(sources.demoEvents[0]), seq: 3 });
  assert.equal((await runner.process('s')).status, 'committed');
  assert.deepEqual(store.read().objects.run.fields.verification.items, [rolling]);
  assert.equal(store.read().sources.s.cursor, 3);
});

test('approving a stale proposal never overwrites a later human correction', async t => {
  const { runner, store } = setup(t, async () => ({ summary: 'Proposed correction', operations: [{ type: 'object.update', id: 'o', patch: { fields: { capacity: 'draft' }, evidence: [{ sourceId: 's', seq: 0 }] } }] }));
  store.commit({ expectedRevision: store.read().revision, operations: draft.operations });
  assert.equal((await runner.process('s')).status, 'review');
  const p = Object.values(store.read().proposals)[0];
  store.commit({ expectedRevision: store.read().revision, operations: [{ type: 'object.update', id: 'o', patch: { fields: { capacity: 'human verified' } } }] });
  const review = runner.review(p.id);
  assert.equal(review.conflicts[0].id, 'o');
  assert.equal(review.changes.find(c => c.field === 'fields.capacity').current, 'human verified');
  await assert.rejects(runner.accept(p.id, store.read().revision), { code: 'conflict' });
  assert.equal(store.read().objects.o.fields.capacity, 'human verified');
  assert.equal(store.read().sources.s.cursor, -1);
  assert.equal(store.read().proposals[p.id].status, 'pending');
});

test('layout changes during generation do not conflict with independent cognition', async t => {
  const { runner, store } = setup(t, async () => {
    const p = store.read().placements.p;
    store.commit({ expectedRevision: store.read().revision, operations: [{ type: 'placement.put', placement: { ...p, position: { x: 4, y: 9 }, collapsed: true } }] });
    return { summary: 'New observation', operations: [{ type: 'object.create', object: { id: 'result', type: 'observation', title: 'Result', evidence: [{ sourceId: 's', seq: 0 }] } }] };
  });
  store.commit({ expectedRevision: store.read().revision, operations: draft.operations });
  assert.equal((await runner.process('s')).status, 'committed');
  assert.deepEqual(store.read().placements.p.position, { x: 4, y: 9 });
  assert.equal(Object.keys(store.read().proposals).length, 0);
});

test('rejecting a proposal pauses tracking without changing cognition or checkpoint', async t => {
  let calls = 0;
  const { runner, store } = setup(t, async () => {
    calls++;
    return { summary: 'Update', operations: [{ type: 'object.update', id: 'o', patch: { title: 'Revised', evidence: [{ sourceId: 's', seq: 0 }] } }] };
  });
  store.commit({ expectedRevision: store.read().revision, operations: [...draft.operations,
    { type: 'source.update', id: 's', patch: { tracking: true } },
    { type: 'settings.update', patch: { automatic: true } },
  ] });
  assert.equal((await runner.process('s')).status, 'review');
  const before = store.read(), proposal = Object.values(before.proposals)[0];
  assert.throws(() => runner.reject(proposal.id, before.revision - 1), { code: 'conflict' });
  assert.deepEqual(store.read(), before);
  runner.reject(proposal.id, before.revision);
  const after = store.read();
  assert.equal(after.revision, before.revision + 1);
  assert.equal(after.sources.s.tracking, false);
  assert.equal(after.sources.s.status, 'paused');
  assert.equal(after.sources.s.cursor, before.sources.s.cursor);
  assert.equal(after.proposals[proposal.id].status, 'rejected');
  assert.deepEqual(after.objects, before.objects);
  await runner.tick();
  assert.equal(calls, 1);
});

test('tool-only batches reach the generator before checkpoint advancement', async t => {
  let generated = 0;
  const { runner, sources, store } = setup(t, async ({ batch, readEvidence }) => {
    generated++;
    assert.equal(batch.skeleton.users.length, 0);
    assert.equal(batch.evidence.candidates[0].type, 'tool-call');
    assert.match((await readEvidence(0)).text, /--threads 2/);
    return { summary: 'Tool evidence examined', operations: [] };
  });
  sources.demoEvents = [{ seq: 0, time: 1795008027632, type: 'tool/call', data: { callId: 'c', name: 'shell', arguments: '{"command":"run --threads 2"}' } }];
  await runner.process('s');
  assert.equal(generated, 1); assert.equal(store.read().sources.s.cursor, 0);
});

test('unchanged protected proposal accepts once and retains current layout', async t => {
  const { runner, store } = setup(t, async () => ({ summary: 'Update', operations: [{ type: 'object.update', id: 'o', patch: { title: 'Revised', evidence: [{ sourceId: 's', seq: 0 }] } }, { type: 'placement.put', placement: { ...store.read().placements.p, label: 'Reviewed' } }] }));
  store.commit({ expectedRevision: store.read().revision, operations: draft.operations });
  await runner.process('s'); const p = Object.values(store.read().proposals)[0];
  store.commit({ expectedRevision: store.read().revision, operations: [{ type: 'placement.put', placement: { ...store.read().placements.p, position: { x: 12, y: 8 } } }] });
  await runner.accept(p.id, store.read().revision);
  assert.equal(store.read().objects.o.title, 'Revised');
  assert.deepEqual(store.read().placements.p.position, { x: 12, y: 8 });
  await assert.rejects(runner.accept(p.id, store.read().revision), { code: 'missing' });
});
