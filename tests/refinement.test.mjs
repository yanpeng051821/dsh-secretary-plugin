import test from 'node:test';
import assert from 'node:assert/strict';
import { CognitiveStore } from '../src/store.mjs';
import { fieldPatch, formatTime, needsVerification, objectTypes } from '../src/model.mjs';
import { readContext } from '../src/context.mjs';
import { mapLayout } from '../src/map-layout.mjs';
import { Sources, redact } from '../src/sources.mjs';
import { reviewOperations } from '../src/review.mjs';


test('field edits merge only changed values and cannot remove provenance', () => {
  const base = { summary: 'before', port: 12, legacyProvenance: { lines: [1] }, extra: true };
  assert.deepEqual(fieldPatch(base, { summary: 'after', port: 12, legacyProvenance: {}, extra: true }), { summary: 'after' });
  assert.match(formatTime('2026-11-18T13:21:00Z'), /21:21:00.*UTC\+8/);
  assert.ok(objectTypes.configuration.meaning);
});

test('tool calls and results paginate without silently dropping evidence', async () => {
  const sources = new Sources({}), source = { id: 's', kind: 'demo', cursor: -1 };
  sources.demoEvents = Array.from({ length: 205 }, (_, seq) => ({ seq, time: 1795008027632, type: seq % 2 ? 'tool/result' : 'tool/call', data: seq % 2 ? { message: { callId: `c${seq-1}`, content: [{ type: 'text', text: 'result' }] } } : { name: 'shell', callId: `c${seq}`, arguments: '{}' } }));
  const seen = [];
  let batch;
  while ((batch = await sources.batch(source))) { seen.push(...batch.evidenceIndex.map(e => e.seq)); source.cursor = batch.to; source.fingerprint = batch.fingerprint; }
  assert.deepEqual(seen, Array.from({ length: 205 }, (_, i) => i));
});

test('credential masking covers common quoted flags and URL authentication without erasing SSH ports', () => {
  const text = redact('ssh -p 11557 host; sshpass -p "FLAG SECRET" ssh host; app --password \'LONG SECRET\'; https://user:URLSECRET@host/path?access_token=TOKENVALUE');
  for (const secret of ['FLAG SECRET', 'LONG SECRET', 'URLSECRET', 'TOKENVALUE']) assert.ok(!text.includes(secret));
  assert.match(text, /-p 11557/);
});

test('mixed text and tool blocks retain arguments and remove nested credentials', async () => {
  const sources = new Sources({}), source = { id: 's', kind: 'codebuddy' };
  sources.raw = async () => [{ type: 'assistant', message: { content: [{ type: 'text', text: 'Preparing execution' }, { type: 'thinking', thinking: 'INTERNAL' }, { type: 'tool_use', name: 'shell', input: { command: 'run --threads 2 --password "TWO WORDS SECRET"', password: 'NESTED_SECRET' } }] } }];
  const result = await sources.evidence(source, 0);
  assert.match(result.text, /--threads 2/);
  for (const secret of ['INTERNAL', 'TWO WORDS SECRET', 'NESTED_SECRET']) assert.ok(!result.text.includes(secret));
  assert.doesNotThrow(() => JSON.parse(result.text));
});

test('compact tree geometry has stable dimensions, shared identities and no overlaps', () => {
  const state = { objects: { t: { type: 'task', title: '持续任务', fields: {} }, x: { type: 'artifact', title: '很长的中文产物名称'.repeat(3), fields: {} } }, placements: { root: { id: 'root', sourceId: 's', objectId: 't', order: 0 } } };
  for (let i = 0; i < 20; i++) state.placements[`p${i}`] = { id: `p${i}`, parentId: 'root', sourceId: 's', objectId: 'x', order: i };
  const graph = mapLayout(state, 's', () => {}, '');
  assert.equal(graph.nodes.length, 21);
  assert.equal(graph.edges.length, 20);
  for (const [i, a] of graph.nodes.entries()) {
    assert.equal(a.height, 52); assert.ok(a.width <= 244);
    for (const b of graph.nodes.slice(i + 1)) assert.ok(!(a.position.x < b.position.x + b.width && a.position.x + a.width > b.position.x && a.position.y < b.position.y + b.height && a.position.y + a.height > b.position.y));
  }
});

test('generic research objects preserve scoped identity and discover cross-task constraints', t => {
  const store = new CognitiveStore(':memory:'); t.after(() => store.close());
  const object = (id, type, fields = {}) => ({ type: 'object.create', object: { id, type, title: id, fields } });
  store.commit({ expectedRevision: 0, operations: [
    { type: 'source.add', source: { id: 'a', kind: 'demo', title: '论文研读', locator: 'demo' } },
    { type: 'source.add', source: { id: 'b', kind: 'demo', title: '实验设计', locator: 'demo2' } },
    object('reading', 'task'), object('experiment', 'task'), object('paper', 'research_paper', { doi: 'fixture:123' }),
    object('constraint', 'constraint', { summary: '不能把训练数据用于最终测试' }),
    object('local-report', 'artifact', { path: '/reports/result.csv', hostScope: 'local' }),
    object('remote-report', 'artifact', { path: '/reports/result.csv', hostScope: 'remote' }),
    { type: 'placement.put', placement: { id: 'pa', sourceId: 'a', objectId: 'reading' } },
    { type: 'placement.put', placement: { id: 'pb', sourceId: 'b', objectId: 'experiment' } },
    { type: 'relation.put', relation: { id: 'paper-task', from: 'paper', to: 'reading', kind: 'belongs_to', basis: '研读材料' } },
    { type: 'relation.put', relation: { id: 'cross-constraint', from: 'constraint', to: 'experiment', kind: 'constrains', basis: '实验评测约束' } },
  ] });
  const s = store.read();
  assert.equal(readContext(s, 'a', { taskId: 'reading', type: 'research_paper' }).items[0].id, 'paper');
  assert.equal(readContext(s, 'b', { query: '最终测试' }).items[0].id, 'constraint');
  assert.equal(readContext(s, 'b', { query: 'fixture:123' }).total, 0);
  assert.throws(() => readContext(s, 'b', { kind: 'object', objectId: 'paper' }), { code: 'forbidden' });
  assert.notEqual(s.objects['local-report'].id, s.objects['remote-report'].id);
});

test('proposal diff reflects final sequential edits and checks changed relation endpoints', () => {
  const base = { objects: { o: { id: 'o', title: 'Original', fields: { a: 1 } }, target: { id: 'target', title: 'Target', fields: {} } }, placements: {}, relations: {} };
  const current = structuredClone(base); current.objects.target.title = 'Changed meaning';
  const review = reviewOperations(base, current, [
    { type: 'object.update', id: 'o', patch: { fields: { a: 2 } } },
    { type: 'object.update', id: 'o', patch: { fields: { a: 3, b: 4 } } },
    { type: 'relation.put', relation: { id: 'r', from: 'o', to: 'target', kind: 'supports', basis: 'fixture' } },
  ]);
  assert.deepEqual(review.changes.filter(c => c.field === 'fields.a').map(c => [c.base, c.proposed]), [[1, 3]]);
  assert.equal(review.conflicts[0].id, 'target');
});

test('remote login and unlabelled trailing text never reach history or quoted previews',()=>{
  for(const sep of ['，',',','；',':',' ']){
    const line='连接 ssh -p 2222 demo@example.invalid'+sep+'EXAMPLE@DUMMY';
    assert.equal(redact('前文\n'+line+'\n后文'),'前文\n[REDACTED]\n后文');
    assert.equal(redact(redact(line)),'[REDACTED]');
  }
});

test('separate login line stays masked across blank lines and CRLF',()=>{
  for (const sep of ['\n','\r\n','\n\n  ']){
    const s='说明'+sep+'ssh -p 2222 demo@example.invalid'+sep+'EXAMPLE#DUMMY!'+sep+'后续任务';
    assert.equal(redact(s),'说明'+sep.replace(/ +$/,'')+'[REDACTED]'+sep+'后续任务');
  }
  assert.doesNotMatch(redact('test@EXAMPLE@DUMMY'),/DUMMY/);
});
