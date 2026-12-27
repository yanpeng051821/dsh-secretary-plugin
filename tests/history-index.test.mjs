import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile, appendFile, truncate, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { zstdCompressSync, constants } from 'node:zlib';
import { digest } from '../src/sources.mjs';
import { CognitiveStore } from '../src/store.mjs';
import { SecretaryRunner } from '../src/runner.mjs';
import { runFullBuild } from '../src/full-build.mjs';
import { fixture, source, headerLine, user, evidence, physical, provenance } from './history-index-fixture.mjs';

const zip = input => zstdCompressSync(input, { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
async function setup(t, compressed = false) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-index-unit-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, ...fixture(dir, compressed) };
}

test('historical jobs retain their snapshot, stop on failure, and resume after reopening before processing new events', async t => {
  const { sources, file, dir } = await setup(t);
  await writeFile(file, headerLine + [user(0, 'first'), user(1, 'second')].map(physical).join(''));
  const db = join(dir, 'history.sqlite');
  let store = new CognitiveStore(db);
  let runner;
  t.after(async () => { await runner?.dispose(); store.close(); });
  store.commit({ expectedRevision: 0, operations: [
    { type: 'source.add', source: { ...source, title: 'history test' } },
    { type: 'settings.update', patch: { consent: true, provider: 'fixture', model: 'fixture', batchSize: 1 } },
  ] });
  const seen = [];
  const generate = async ({ batch, readEvidence }) => {
    seen.push([batch.from, batch.to, batch.total]);
    assert.throws(() => readEvidence(batch.to + 1), { code: 'invalid' });
    if (seen.length === 2) throw Object.assign(Error('failed'), { code: 'model-request' });
    return { summary: 'Examined', operations: [] };
  };
  runner = new SecretaryRunner(store, sources, generate);
  const job = await runner.startHistory('s');
  await appendFile(file, physical(user(2, 'newly appended')));
  assert.equal((await runner.process('s')).more, true);
  await runner.tick();
  assert.equal(runner.coverage().s.historyJob.status, 'failed');
  await runner.tick();
  assert.equal(seen.length, 2);
  await runner.dispose(); store.close();
  store = new CognitiveStore(db);
  runner = new SecretaryRunner(store, fixture(dir).sources, generate);
  assert.equal((await runner.startHistory('s')).id, job.id);
  assert.equal((await runner.process('s')).more, false);
  assert.equal(runner.coverage().s.historyJob.status, 'completed');
  assert.equal(store.read().sources.s.cursor, 1);
  assert.deepEqual(store.historyBatches(job.id).map(row => row.outcome), ['committed', 'failed', 'committed']);
  assert.equal((await runner.process('s')).status, 'committed');
  assert.deepEqual(seen, [[0, 0, 2], [1, 1, 2], [1, 1, 2], [2, 2, 3]]);
});

test('a rewrite beyond the current batch but inside a fixed historical target prevents submission', async t => {
  const { sources, file } = await setup(t);
  await writeFile(file, headerLine + [user(0, 'first'), user(1, 'second')].map(physical).join(''));
  const store = new CognitiveStore(':memory:');
  store.commit({ expectedRevision: 0, operations: [
    { type: 'source.add', source: { ...source, title: 'history test' } },
    { type: 'settings.update', patch: { consent: true, provider: 'fixture', model: 'fixture', batchSize: 1 } },
  ] });
  const runner = new SecretaryRunner(store, sources, async () => {
    await writeFile(file, headerLine + [user(0, 'first'), user(1, 'rewritten')].map(physical).join(''));
    return { summary: 'Examined', operations: [] };
  });
  t.after(async () => { await runner.dispose(); store.close(); });
  await runner.startHistory('s');
  await assert.rejects(runner.process('s'), { code: 'source-changed' });
  assert.equal(store.read().sources.s.cursor, -1);
  assert.equal(runner.coverage().s.historyJob.status, 'failed');
  const previousId = runner.coverage().s.historyJob.id;
  runner.abandonHistory('s');
  assert.equal(runner.coverage().s.historyJob.status, 'abandoned');
  assert.notEqual((await runner.startHistory('s')).id, previousId);
  assert.equal(store.historyBatches(previousId)[0].failure.code, 'source-changed');
});

test('a crash between committing cognition and saving batch diagnostics is reconciled from the commit', async t => {
  const { file, sources, dir } = await setup(t);
  await writeFile(file, headerLine + [user(0, 'first'), user(1, 'second')].map(physical).join(''));
  const db = join(dir, 'interrupted.sqlite');
  let store = new CognitiveStore(db);
  t.after(() => store.close());
  store.commit({ expectedRevision: 0, operations: [{ type: 'source.add', source: { ...source, title: 'test' } }] });
  const target = await sources.tail(store.read().sources.s);
  const job = { id: 'job', start: 0, target, status: 'running' };
  store.writeHistoryJob('s', job);
  store.writeBatchRun('s', { batchId: 'batch', jobId: 'job', outcome: 'running', attempts: [{ from: 0, to: 0 }],
    trace: [{ stage: 'commit', outcome: 'started' }] });
  const batch = await sources.batch(store.read().sources.s, 1);
  const result = store.applyBatch({ sourceId: 's', cursor: 0, fingerprint: batch.fingerprint, expectedRevision: 1,
    requestId: 'batch', summary: 'Examined', operations: [] });
  store.close();
  store = new CognitiveStore(db);
  assert.equal(store.readBatchRun('s').revision, result.revision);
  assert.equal(store.historyBatches(job.id)[0].outcome, 'committed');
  assert.equal(store.historyBatches(job.id)[0].operations, 0);
  assert.deepEqual(store.recentBatches('s')[0].trace.at(-1), {
    at: store.readBatchRun('s').finishedAt, stage: 'commit', outcome: 'passed', code: 'recovered-commit',
    revision: result.revision, operations: 0, cursor: 0,
  });
  const runner = new SecretaryRunner(store, sources, async () => assert.fail('unexpected model call'));
  assert.equal(runner.coverage().s.historyJob.status, 'interrupted');
  assert.equal(store.read().sources.s.cursor, 0);
});

test('history pauses at a human review and approval resumes only the remaining range', async t => {
  const { file, sources } = await setup(t);
  await writeFile(file, headerLine + [user(0, 'first'), user(1, 'second')].map(physical).join(''));
  const store = new CognitiveStore(':memory:');
  store.commit({ expectedRevision: 0, operations: [
    { type: 'source.add', source: { ...source, title: 'history test' } },
    { type: 'settings.update', patch: { consent: true, provider: 'fixture', model: 'fixture', batchSize: 1 } },
    { type: 'object.create', object: { id: 'task', type: 'task', title: 'Current', evidence: [{ sourceId: 's', seq: 0 }] } },
  ] });
  const seen = [];
  const runner = new SecretaryRunner(store, sources, async ({ batch }) => {
    seen.push(batch.from);
    return batch.from ? { summary: 'Examined', operations: [] } : {
      summary: 'Propose edit', operations: [{ type: 'object.update', id: 'task',
        patch: { title: 'Proposed', evidence: [{ sourceId: 's', seq: 0 }] } }],
    };
  });
  t.after(async () => { await runner.dispose(); store.close(); });
  const job = await runner.startHistory('s');
  await runner.tick();
  assert.equal(runner.coverage().s.historyJob.status, 'review');
  assert.equal(store.read().sources.s.cursor, -1);
  await runner.tick();
  assert.deepEqual(seen, [0]);
  const state = store.read(), proposal = Object.values(state.proposals)[0];
  await runner.accept(proposal.id, state.revision);
  assert.equal(runner.coverage().s.historyJob.status, 'queued');
  assert.equal(store.read().objects.task.title, 'Proposed');
  await runner.tick();
  assert.deepEqual(seen, [0, 1]);
  assert.equal(runner.coverage().s.historyJob.status, 'completed');
  assert.deepEqual(store.historyBatches(job.id).map(batch => batch.outcome), ['committed', 'review']);
});

test('tool receipt projection keeps call identity and explicit error without sending result text', async t => {
  const { sources, file } = await setup(t);
  const call = { type: 'tool/call', seq: 0, time: 100,
    data: { turn: 1, step: 1, callId: 'sample-1', name: 'sample', arguments: '{}' } };
  const receipt = { type: 'tool/result', seq: 1, time: 101, surfaceOp: 'append',
    data: { turn: 1, step: 1, message: { id: 'receipt-1', role: 'tool',
      source: { kind: 'tool', callId: 'sample-1' }, toolCallId: 'sample-1', isError: true,
      content: [{ type: 'text', text: 'receipt body must be fetched' }] } } };
  await writeFile(file, headerLine + [call, receipt].map(physical).join(''));
  const batch = await sources.batch(source);
  assert.deepEqual(batch.evidenceIndex.map(({ type, callId, isError }) => [type, callId, isError]),
    [['tool-call', 'sample-1', undefined], ['tool-result', 'sample-1', true]]);
  assert.equal(batch.evidenceIndex[1].match, 'matched');
  assert.equal(batch.evidenceIndex[1].callSeq, 0);
  assert.doesNotMatch(JSON.stringify(batch), /receipt body/);
  assert.match((await sources.evidence(source, 1)).text, /receipt body/);
  const { tool } = sources.project(source, { ...receipt, data: { message: { source: receipt.data.message.source } } }, 1);
  assert.equal(tool.callId, 'sample-1');
  assert.equal(Object.hasOwn(tool, 'isError'), false);
});

test('late receipt resumes over a reopened index and suggests only directly evidenced objects', async t => {
  const { sources, file, dir } = await setup(t);
  const db = join(dir, 'late-session.sqlite');
  const call = { type: 'tool/call', seq: 0, time: 100,
    data: { turn: 1, step: 1, callId: 'changes', name: 'apply', arguments: '{}' } };
  const receipt = (seq, id, sourceId = id) => ({ type: 'tool/result', seq, time: 100 + seq, surfaceOp: 'append',
    data: { turn: 1, step: 1, message: { id: `receipt-${seq}`, role: 'tool',
      source: { kind: 'tool', callId: sourceId }, toolCallId: id, content: [] } } });
  await writeFile(file, headerLine + physical(call));
  let store = new CognitiveStore(db);
  let runner;
  const create = (id, type) => ({ type: 'object.create', object: { id, type, title: id, evidence: [{ sourceId: 's', seq: 0 }] } });
  t.after(async () => { await runner?.dispose(); store.close(); });
  store.commit({ expectedRevision: 0, operations: [
    { type: 'source.add', source: { ...source, title: 'synthetic' } },
    { type: 'settings.update', patch: { consent: true, provider: 'fixture', model: 'fixture' } },
  ] });
  runner = new SecretaryRunner(store, sources, async ({ batch, context }) => {
    assert.equal(batch.to, 0);
    assert.equal(context.receiptTargets, undefined);
    return { summary: 'Track configuration awaiting receipt', operations: [create('config', 'configuration'), create('task', 'task')] };
  });
  await runner.process('s'); await runner.dispose(); store.close();
  store = new CognitiveStore(db);
  const checkpoint = store.read().sources.s;
  const reopened = fixture(dir, false).sources;
  await appendFile(file, [receipt(1, 'changes'), { ...call, seq: 2 }, receipt(3, 'changes'), receipt(4, 'missing')].map(physical).join(''));
  const batch = await reopened.batch(checkpoint);
  assert.equal(batch.from, 1);
  assert.deepEqual(batch.evidenceIndex.filter(x => x.type === 'tool-result').map(x => [x.seq, x.match, x.callSeq, x.isError]), [
    [1, 'matched', 0, undefined], [3, 'ambiguous', undefined, undefined],
    [4, 'not-found', undefined, undefined],
  ]);
  assert.equal(reopened.project(source, receipt(5, 'changes', 'different'), 5, true).toolKey, undefined);
  assert.equal(Object.hasOwn(batch.evidenceIndex[0], 'toolKey'), false);
  assert.equal(batch.evidenceIndex[0].callTool, 'apply');
  runner = new SecretaryRunner(store, reopened, async ({ context, readEvidence }) => {
    assert.deepEqual(context.receiptTargets.items, [{ receiptSeq: 1, callSeq: 0, items: [
      { id: 'config', type: 'configuration' }, { id: 'task', type: 'task' },
    ], total: 2, nextOffset: null }]);
    assert.equal((await readEvidence(0)).seq, 0);
    throw Object.assign(new Error('Did not settle the evidence'), { code: 'draft-rejected' });
  });
  await assert.rejects(runner.process('s'), { code: 'draft-rejected' });
  assert.equal(store.read().sources.s.cursor, checkpoint.cursor);
  assert.equal(store.read().sources.s.fingerprint, checkpoint.fingerprint);
  assert.deepEqual(store.read().objects.config.evidence, [{ sourceId: 's', seq: 0 }]);
  runner.generate = async () => ({ summary: 'Record receipt without asserting success', operations: [{
    type: 'object.update', id: 'config', patch: { evidence: [{ sourceId: 's', seq: 1 }],
      fields: { verification: { status: 'pending', items: ['Receipt has no confirming output'] } } },
  }] });
  assert.equal((await runner.process('s')).status, 'committed');
  assert.equal(store.read().sources.s.cursor, 4);
  assert.deepEqual(store.read().objects.config.evidence.map(ref => ref.seq), [0, 1]);
  assert.equal(store.read().objects.config.fields.verification.status, 'pending');
  assert.equal((await runner.process('s')).status, 'caught-up');
});

for (const kind of ['native-snapshot', 'native-resume', 'bounded-history']) test(`${kind}: context projections are not replayed in secretary batches`, async t => {
  const { sources, file } = await setup(t);
  const first = { ...provenance, data: { ...provenance.data, mode: 'full-fidelity',
    activeContext: { kind }, contextProjection: { version: 1, startSeq: 2, endSeq: 7 } } };
  const rows = [
    first, user(1, 'original task'),
    { type: 'turn/start', seq: 2, time: 102, data: { turn: 1 } },
    { ...user(3, 'retained copy'), surfaceOp: { op: 'replace', startSeq: 1, endSeq: 1 },
      sourceEventSeqs: [1], data: { ...user(3, 'retained copy').data, source: { kind: 'plugin:session-importer/restored-context' } } },
    { type: 'step/start', seq: 4, time: 104, data: { turn: 1, step: 1 } },
    { type: 'assistant/message', seq: 5, time: 105, surfaceOp: 'append', data: { turn: 1, step: 1, stream: [],
      message: { id: 'assistant-5', role: 'assistant', content: [{ type: 'text', text: 'copied reply' }],
        source: { kind: 'model', provider: 'session-importer-context', model: 'codex' } } } },
    { type: 'step/end', seq: 6, time: 106, data: { turn: 1, step: 1 } },
    { type: 'turn/end', seq: 7, time: 107, data: { turn: 1, reason: { kind: 'completed' } } },
  ];
  await writeFile(file, headerLine + rows.map(physical).join(''));
  const initial = await sources.batch(source);
  assert.deepEqual(initial.events.map(e => e.text), ['original task']);
  const humans=await sources.fullUserPage(source,{seq:0,part:0},32,{target:await sources.tail(source)});
  assert.deepEqual(humans.items.map(e=>e.text),['original task']);
  assert.deepEqual(humans.directory,[]);
  assert.equal(initial.to, 7);
  assert.match((await sources.evidence(source, 5)).text, /copied reply/);
  await appendFile(file, physical(user(8, 'real continuation')));
  const next = await sources.batch({ ...source, cursor: initial.to, fingerprint: initial.fingerprint });
  assert.deepEqual(next.events.map(e => e.text), ['real continuation']);
});

test('full-build tools resume a split human message, never dispatch other roles early, and pin the source end',async t=>{
  const {sources,file,dir}=await setup(t,true), store=new CognitiveStore(join(dir,'clone.sqlite'));
  t.after(()=>store.close());
  const first='x'.repeat(4999)+'\u{1F4A1}'+'y'.repeat(12700)+' password=HIDDEN\nEND';
  const reply={type:'assistant/message',seq:2,time:102,surfaceOp:'append',data:{turn:1,step:1,stream:[],
    message:{id:'a',role:'assistant',content:[{type:'text',text:'REPLY_ONLY'}],source:{kind:'model',provider:'fixture',model:'fixture'}}}};
  const summary={seq:3,time:103,type:'plugin:session-importer/source-checkpoint',ignorable:true,data:{summary:'RECORD_ONLY'}};
  await writeFile(file,zip(headerLine+[user(0,first),user(1,''),reply,summary,user(4,'last human')].map(physical).join('')));
  store.commit({expectedRevision:0,operations:[{type:'source.add',source:{...source,title:'test'}}]});
  const args={store,sources,sourceId:source.id}, parts=[];
  let n=0;
  await assert.rejects(()=>runFullBuild({...args,ask:async turn=>{
    if(turn.stage==='briefing')return null;
    if(n++)throw Error('restart');
    const page=await turn.readUsers(1);parts.push(...page.items);
    assert.equal(page.items[0].complete,false);
    return {items:[]};
  }}),/restart/);
  await appendFile(file,zip(physical(user(5,'FUTURE_ONLY'))));
  const job=await runFullBuild({...args,ask:async turn=>{
    if(['skeleton','timeline'].includes(turn.stage)){
      assert.doesNotMatch(JSON.stringify(turn.input),/RECORD_ONLY|REPLY_ONLY|FUTURE_ONLY|HIDDEN/);
      await assert.rejects(()=>turn.read('reply',[2]),/工序/);
    }
    if(turn.stage==='timeline'){
      let p;do{p=await turn.readUsers(3);parts.push(...p.items);}while(!p.done);
      return {items:[{title:'user goal',quote:'last human',refs:[4]}]};
    }
    if(turn.stage==='skeleton')return {tasks:[{id:'t',title:'goal',summary:'goal',refs:[4]}]};
    if(turn.stage==='fill'){
      assert.deepEqual((await turn.listEvidence({kind:'reply'})).items,[{seq:2,type:'assistant'}]);
      assert.deepEqual((await turn.listEvidence({kind:'record'})).items,[{seq:3,type:'source-summary'}]);
      assert.equal((await turn.read('reply',[2]))[0].text,'REPLY_ONLY');
      assert.equal((await turn.read('record',[3]))[0].text,'RECORD_ONLY');
      await assert.rejects(()=>turn.read('record',[2]),/范围/);
      return {facts:[],links:[]};
    }
    return {note:'reviewed',tasks:[],facts:[],links:[],remove:[]};
  }});
  assert.deepEqual(parts.filter(p=>p.complete).map(p=>p.seq),[0,1,4]);
  assert.deepEqual(parts.filter(p=>p.seq===0).map(p=>p.part),[0,1,2,3]);
  assert.equal(parts.filter(p=>p.seq===0).map(p=>p.text).join(''),first.replace('HIDDEN','[REDACTED]'));
  assert.deepEqual([job.userMessages,job.cursor],[3,4]);
});

test('imported source summaries are discoverable evidence, and reindex keeps the physical cursor', async t => {
  const { sources, file } = await setup(t);
  const summary = { type: 'plugin:session-importer/source-checkpoint', seq: 2, time: 102, ignorable: true,
    data: { summary: 'Source checkpoint; password=SECRET' } };
  const rows = [provenance, user(1, 'original task'), summary];
  await writeFile(file, headerLine + rows.map(physical).join(''));
  const batch = await sources.batch(source);
  assert.deepEqual(batch.events.map(event => event.text), ['original task']);
  assert.deepEqual(batch.evidenceIndex, [{ seq: 2, type: 'source-summary', time: 102 }]);
  const evidence = await sources.evidence(source, 2);
  assert.match(evidence.text, /Source checkpoint/);
  assert.doesNotMatch(evidence.text, /SECRET/);
  assert.equal(evidence.provenance.eventHash, digest(summary));

  const db = new DatabaseSync(sources.index.path(source.locator));
  try {
    const meta = JSON.parse(db.prepare('SELECT value FROM meta WHERE id=1').get().value);
    delete meta.projectionVersion;
    const value = JSON.stringify(meta);
    db.prepare('UPDATE meta SET value=?, checksum=? WHERE id=1').run(value,
      createHash('sha256').update(value).digest('hex'));
  } finally { db.close(); }
  const before = sources.index.io.decodedRows;
  await sources.validate(source, batch.to, batch.fingerprint);
  assert.equal(sources.index.io.decodedRows - before, rows.length);
  assert.equal((await sources.batch(source)).fingerprint, batch.fingerprint);
  await appendFile(file, physical(user(3, 'actual continuation')));
  const next = await sources.batch({ ...source, cursor: batch.to, fingerprint: batch.fingerprint });
  assert.deepEqual(next.events.map(event => event.text), ['actual continuation']);
  assert.deepEqual(next.evidenceIndex, []);
});

test('search issued user parts by literal term: bounded continuation, no bodies, adjacent roles or future source',async t=>{
  const {sources,file}=await setup(t,true);
  const token='QUERY_LABEL';
  const summary={type:'plugin:session-importer/source-checkpoint',seq:1,time:101,ignorable:true,data:{summary:'QUERY_LABEL secret'}};
  await writeFile(file,zip(headerLine+[user(0,'x'.repeat(5000)+token+' personal text'),summary,user(2,'not it'),user(3,token)].map(physical).join('')));
  const target=await sources.tail(source);
  await appendFile(file,zip(physical(user(4,token))));
  const find=(seqs,cursor={},limit=1)=>sources.findUserParts(source,seqs,{query:token,limit,...cursor},{target});
  const a=await find([0,2,3]);assert.deepEqual(a.items,[{seq:0,part:1}]);assert.ok(a.next);
  const b=await find([0,2,3],a.next);assert.deepEqual(b.items,[{seq:3,part:0}]);assert.equal(b.next,null);
  await assert.rejects(()=>find([4]),/范围/);await assert.rejects(()=>find([1]),/用户/);
  assert.deepEqual((await find([2])).items,[]);assert.doesNotMatch(JSON.stringify(a),/personal|QUERY_LABEL/);
});

for (const compressed of [false, true]) test(`V4 ${compressed ? 'Zstandard frames' : 'JSONL'}: legacy checkpoint, logical provenance, append and torn write`, async t => {
  const { sources, file, io } = await setup(t, compressed);
  const rows = [provenance, user(1, 'human fixture; password=SECRET'), evidence(2, { password: 'HIDDEN' }),
    { ...evidence(3, { value: 'verified' }), sourceEventSeqs: [0, 1, 2] }];
  const encode = compressed ? zip : v => Buffer.from(v);
  await writeFile(file, Buffer.concat([encode(headerLine), encode(rows.map(physical).join(''))]));
  const s = { ...source, cursor: 3, fingerprint: digest(rows) };
  assert.equal(await sources.batch(s), null);
  const first = await sources.batch(source, 1);
  assert.equal(first.to, 3); assert.equal(first.userMessages, 1); assert.match(first.events[0].text, /human fixture/);
  assert.ok(!JSON.stringify(first).includes('SECRET')); assert.equal(first.importCoverage.importedSpan, 'partial');
  const ref = await sources.evidence(s, 3);
  assert.equal(ref.provenance.eventHash, digest(rows[3])); assert.equal(ref.provenance.sessionId, source.locator);
  assert.deepEqual(JSON.parse(ref.text).sourceEventSeqs, [0, 1, 2]);
  assert.ok(!(await sources.evidence(s, 2)).text.includes('HIDDEN'));
  const oldSize = (await stat(file)).size;
  const appended = user(4, 'new exact event'), bytes = encode(physical(appended));
  await appendFile(file, bytes);
  const next = await sources.batch(s);
  assert.equal(next.from, 4); assert.equal(next.to, 4); assert.equal(sources.index.io.verifyBytes, oldSize);
  assert.equal(sources.index.io.scanBytes, oldSize + bytes.length); assert.equal(sources.index.io.decodedRows, 5);
  // A second workspace can still have a legacy checkpoint in the new tail.
  await sources.validate(source, 4, digest([...rows, appended]));
  await assert.rejects(sources.validate(source, 4, '0'.repeat(64)), { code: 'source-changed' });
  const end = (await stat(file)).size, row5 = encode(physical(user(5, 'final')));
  await appendFile(file, row5.subarray(0, -1));
  await assert.rejects(sources.batch(s), { code: 'source-changed' });
  await appendFile(file, row5.subarray(-1));
  assert.equal((await sources.batch(s)).to, 5); assert.ok(io.metadataBytes > 0);
  await truncate(file, end);
  await assert.rejects(sources.validate(source, 5, next.fingerprint), { code: 'source-changed' });
});

test('corrupt indexed projection or malformed physical event never supplies evidence', async t => {
  const { sources, file } = await setup(t);
  await writeFile(file, headerLine + physical(user(0, 'original')));
  await sources.batch(source);
  const db = new DatabaseSync(sources.index.path(source.locator));
  try { db.exec("UPDATE events SET payload='{}' WHERE seq=0"); } finally { db.close(); }
  await assert.rejects(sources.evidence(source, 0), { code: 'index-corrupt' });
  await appendFile(file, physical(user(9, 'gap')));
  await assert.rejects(sources.batch(source), { code: 'source-changed' });
});

test('runner repairs draft before submission, validates proposal again after rewrite, leaves checkpoint untouched', async t => {
  const { sources, file } = await setup(t), store = new CognitiveStore(':memory:');
  await writeFile(file, headerLine + physical(user(0, 'original')));
  store.commit({ expectedRevision: 0, operations: [
    { type: 'source.add', source: { ...source, title: 'synthetic' } },
    { type: 'settings.update', patch: { consent: true, provider: 'fixture', model: 'fixture' } },
    { type: 'object.create', object: { id: 'o', title: 'protected', type: 'task', evidence: [{ sourceId: 's', seq: 0 }] } },
  ] });
  const runner = new SecretaryRunner(store, sources, async ({ readEvidence, validateDraft }) => {
    assert.match((await readEvidence(0)).text, /original/);
    assert.throws(() => readEvidence(1), { code: 'invalid' });
    assert.throws(() => validateDraft({ summary: 'Invalid operation fixture', operations: [{ type: 'settings.update', patch: {} }] }), { code: 'forbidden' });
    const draft = { summary: 'fixture', operations: [{ type: 'object.update', id: 'o', patch: { title: 'updated', evidence: [{ sourceId: 's', seq: 0 }] } }] };
    validateDraft(draft); return draft;
  });
  t.after(async () => { await runner.dispose(); store.close(); });
  assert.equal((await runner.process('s')).status, 'review');
  const p = Object.values(store.read().proposals)[0];
  await writeFile(file, headerLine + physical(user(0, 'rewritten')));
  await assert.rejects(runner.accept(p.id, store.read().revision), { code: 'source-changed' });
  assert.equal(store.read().sources.s.cursor, -1); assert.equal(store.read().proposals[p.id].status, 'pending');
});

test('cancelling a cold index never publishes a partial generation', async t => {
  const { sources, file } = await setup(t);
  const data = 'a'.repeat(20000);
  await writeFile(file, headerLine + Array.from({ length: 50 }, (_, i) => physical(user(i, data))).join(''));
  const ctrl = new AbortController();
  const original = sources.index.project;
  sources.index.project = row => { if (row.seq === 4) ctrl.abort(); return original(row); };
  await assert.rejects(sources.batch(source, 1, { signal: ctrl.signal }), { name: 'AbortError' });
  sources.index.project = original;
  assert.equal((await sources.batch(source, 1)).total, 50);
});

test('multi-MiB tool evidence is clipped; oversized zstd tool result or corrupt append cannot advance the checkpoint', async t => {
  const { sources, file } = await setup(t, true);
  const result = (seq, text) => ({ type: 'tool/result', seq, time: 100 + seq, surfaceOp: 'append',
    data: { turn: 1, step: 1, message: { id: `r${seq}`, role: 'tool', source: { kind: 'tool', callId: 'fixture-call' },
      toolCallId: 'fixture-call', isError: false, content: [{ type: 'text', text }] } } });
  await writeFile(file, Buffer.concat([zip(headerLine), zip(physical(result(0, 'prefix password=SECRET\n' + 'x'.repeat(2 * 1024 * 1024))))]));
  const b = await sources.batch(source);
  const checkpoint = { ...source, cursor: b.to, fingerprint: b.fingerprint };
  const store = new CognitiveStore(':memory:');
  store.commit({ expectedRevision: 0, operations: [
    { type: 'source.add', source: { ...source, title: 'tool fixture' } },
    { type: 'settings.update', patch: { consent: true, model: 'fixture', provider: 'fixture' } },
  ] });
  const runner = new SecretaryRunner(store, sources, async () => ({ summary: 'stub', operations: [] }));
  t.after(async () => { await runner.dispose(); store.close(); });
  await runner.process('s');
  const e = await sources.evidence(checkpoint, 0);
  assert.equal(e.text.length, 16000); assert.equal(e.truncated, true); assert.ok(!e.text.includes('SECRET'));
  assert.equal(b.evidenceIndex[0].callId, 'fixture-call'); assert.equal(b.events.length, 0);
  const size = (await stat(file)).size;
  await appendFile(file, zip(physical(result(1, 'x'.repeat(32 * 1024 * 1024)))));
  await assert.rejects(runner.process('s'), { code: 'too-large' });
  assert.equal(store.read().sources.s.fingerprint, b.fingerprint); assert.equal(store.read().sources.s.cursor, 0);
  await truncate(file, size);
  const good = zip(physical(user(1, 'after repair'))), broken = Buffer.from(good);
  broken[broken.length - 1] ^= 255;
  await appendFile(file, broken);
  await assert.rejects(runner.process('s'), { code: 'source-changed' });
  assert.equal(store.read().sources.s.cursor, 0);
  await truncate(file, size); await appendFile(file, good);
  assert.equal((await runner.process('s')).status, 'committed'); assert.equal(store.read().sources.s.cursor, 1);
});
