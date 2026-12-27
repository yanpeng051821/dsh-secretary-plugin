import test from 'node:test';
import assert from 'node:assert/strict';
import { CognitiveStore } from '../src/store.mjs';
import { runIncrementalBuild } from '../src/full-build-incremental.mjs';

function published(t, cursor = 1) {
  const s = new CognitiveStore(':memory:'); t.after(() => s.close());
  s.commit({ expectedRevision: 0, operations: [{ type: 'source.add', source: { id: 's', kind: 'dsh', locator: 'loc', title: '会话' }, primary: true }] });
  s.commit({ expectedRevision: 1, actor: 'secretary', summary: 'initial build', operations: [
    { type: 'object.create', object: { id: 'task', type: 'task', title: '主任务', fields: { summary: '原摘要' }, evidence: [{ sourceId: 's', seq: 0 }] } },
    { type: 'placement.put', placement: { id: 'node-task', sourceId: 's', objectId: 'task', parentId: null, order: 0 } },
    { type: 'object.create', object: { id: 'f1', type: 'observation', title: '旧观察', fields: { summary: '旧摘要' }, evidence: [{ sourceId: 's', seq: 0 }] } },
    { type: 'placement.put', placement: { id: 'node-f1', sourceId: 's', objectId: 'f1', parentId: 'node-task', order: 1 } },
  ] });
  s.commit({ expectedRevision: 2, actor: 'system', summary: 'checkpoint', operations: [{ type: 'source.update', id: 's', patch: { cursor, fingerprint: 'fp' + cursor } }] });
  return s;
}

function pager(users, dir = []) {
  const calls = [];
  const fn = async (source, position, limit) => {
    calls.push({ ...position });
    const items = users.filter(u => u.seq >= position.seq && u.part >= position.part).slice(0, limit);
    const last = items.at(-1);
    const next = last ? { seq: last.seq, part: last.part + 1 } : { seq: position.seq, part: position.part };
    const done = !users.some(u => u.seq > next.seq || (u.seq === next.seq && u.part >= next.part));
    return { items, directory: dir, next, done };
  };
  fn.calls = calls;
  return fn;
}

function sourcesFor(cursor, users, dir = []) {
  const page = pager(users, dir);
  return { page, tail: async () => ({ cursor, fingerprint: 'fp' + cursor }), fullUserPage: page,
    replyExcerpt: async (s, seq) => ({ seq, text: 'reply ' + seq, truncated: false }),
    evidence: async (s, seq) => ({ seq, text: 'evidence ' + seq, truncated: false }) };
}

test('incremental reads only messages after the published cursor and commits new objects', async t => {
  const store = published(t);
  const users = [{ seq: 2, part: 0, text: '新增问题', complete: true }, { seq: 4, part: 0, text: '用户更正', complete: true }];
  const sources = sourcesFor(5, users, [{ seq: 3, type: 'assistant' }]);
  let seen;
  const ask = async turn => {
    seen = turn;
    const v = { note: '新增观察', facts: [{ id: 'f2', type: 'observation', title: '新观察', summary: '新摘要', refs: [2], parentId: 'task' }], links: [], tasks: [], revisions: [] };
    await turn.validate(v);
    return v;
  };
  const res = await runIncrementalBuild({ store, sources, sourceId: 's', ask });
  assert.equal(res.status, 'committed');
  assert.equal(res.revision, 4);
  assert.equal(res.cursor, 5);
  assert.deepEqual(res.newUsers, [2, 4]);
  assert.deepEqual(sources.page.calls, [{ seq: 2, part: 0 }], 'starts reading right after the cursor');
  assert.deepEqual(seen.input.newUsers.map(u => u.seq), [2, 4]);
  assert.ok(seen.input.allowedRefs.includes(0) && seen.input.allowedRefs.includes(4));
  const state = store.read();
  assert.equal(state.sources.s.cursor, 5);
  assert.equal(state.sources.s.fingerprint, 'fp5');
  assert.equal(state.objects.f2.title, '新观察');
  assert.equal(state.placements['node-f2'].parentId, 'node-task');
  assert.equal(state.revision, 4);
});

test('incremental revises an existing object with a recorded reason and keeps other fields', async t => {
  const store = published(t);
  const sources = sourcesFor(3, [{ seq: 2, part: 0, text: '更正', complete: true }]);
  const ask = async turn => {
    const v = { note: '更正观察', facts: [{ id: 'f1', type: 'observation', title: '旧观察', summary: '改后摘要', refs: [2], parentId: 'task' }], links: [], tasks: [],
      revisions: [{ target: 'f1', reason: '用户更正了说法', refs: [2] }] };
    await turn.validate(v); return v;
  };
  const res = await runIncrementalBuild({ store, sources, sourceId: 's', ask });
  assert.equal(res.status, 'committed');
  const state = store.read();
  assert.equal(state.objects.f1.fields.summary, '改后摘要');
  assert.equal(state.objects.f1.type, 'observation');
  assert.equal(state.objects.f1.protected, false);
});

test('human-edited objects are protected from incremental overwrite', async t => {
  const store = published(t);
  store.commit({ expectedRevision: 3, actor: 'user', summary: 'human edit', operations: [
    { type: 'object.update', id: 'f1', patch: { protected: true, fields: { summary: '人工改写' } } } ] });
  const sources = sourcesFor(3, [{ seq: 2, part: 0, text: '更正', complete: true }]);
  const ask = async turn => {
    const v = { note: '试图覆盖', facts: [{ id: 'f1', type: 'observation', title: '旧观察', summary: '机器改写', refs: [2], parentId: 'task' }], links: [], tasks: [],
      revisions: [{ target: 'f1', reason: '用户更正', refs: [2] }] };
    await turn.validate(v); return v;
  };
  await assert.rejects(() => runIncrementalBuild({ store, sources, sourceId: 's', ask }), /人工修改/);
  assert.equal(store.read().objects.f1.fields.summary, '人工改写');
  assert.equal(store.read().sources.s.cursor, 1);
});

test('no new user message leaves the published cursor and revision unchanged', async t => {
  const store = published(t);
  const sources = sourcesFor(1, []);
  let called = 0;
  const res = await runIncrementalBuild({ store, sources, sourceId: 's', ask: async () => { called++; throw Error('should not ask'); } });
  assert.equal(res.status, 'unchanged');
  assert.equal(called, 0);
  assert.equal(store.read().sources.s.cursor, 1);
});

test('native incremental wrapper reuses the secretary session and publishes the delta', async t => {
  const store = published(t);
  const sources = sourcesFor(3, [{ seq: 2, part: 0, text: '新增消息', complete: true }]);
  const tools = new Map(), hooks = new Map();
  let sessionId = null, sent = null;
  const ctx = {
    agents: { async create(opts) {
      sessionId = opts.sessionId;
      opts.setup({ tools: { restrict() {}, register: tool => tools.set(tool.name, tool) }, systemPrompt: { section() {} }, on: (k, f) => hooks.set(k, f) });
      return { dispose: async () => {}, agent: {
        followup: message => { sent = JSON.parse(message.content[0].text); },
        steer() {},
        async whenIdle() {
          await tools.get('full_save').execute({ note: '原生增量', facts: [{ id: 'f9', type: 'observation', title: '新观察', summary: '来自增量', refs: [2], parentId: 'task' }], links: [], tasks: [], revisions: [] }, { concludeTurn() {} });
          hooks.get('session/event')({ id: sessionId }, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
        },
      } };
    } },
    sessionPersistence: { stat: async () => null },
  };
  const { runNativeIncremental } = await import('../src/full-build-agent.mjs');
  const res = await runNativeIncremental(ctx, { store, sources, sourceId: 's', cwd: '.', model: {}, createUserMessage: m => m });
  assert.equal(res.status, 'committed');
  assert.equal(sent.stage, 'fill');
  assert.deepEqual(sent.input.newUsers.map(u => u.seq), [2]);
  const state = store.read();
  assert.equal(state.objects.f9.title, '新观察');
  assert.equal(state.objects.f9.evidence[0].seq, 2);
  assert.equal(state.sources.s.cursor, 3);
  assert.equal(state.revision, 4);
  assert.equal(sessionId, store.db.prepare('select session from full_build_agents').get().session);
});

test('incremental objects carry the same evidence-source labels as a full build', async t => {
  const store = published(t);
  store.db.exec('CREATE TABLE IF NOT EXISTS full_build_work(source TEXT PRIMARY KEY, generation INTEGER NOT NULL, json TEXT NOT NULL)');
  store.db.prepare('INSERT INTO full_build_work VALUES(?,0,?)').run('s', JSON.stringify({
    userSeqs: [0, 2, 4], directory: [{ seq: 1, type: 'tool-result' }, { seq: 3, type: 'assistant' }],
  }));
  const sources = sourcesFor(5, [{ seq: 2, part: 0, text: '新增问题', complete: true }, { seq: 4, part: 0, text: '用户更正', complete: true }],
    [{ seq: 1, type: 'tool-result' }, { seq: 3, type: 'assistant' }]);
  const ask = async turn => {
    const v = { note: '增量新增', facts: [{ id: 'f2', type: 'observation', title: '新观察', summary: '新摘要', refs: [2], parentId: 'task' }],
      links: [], tasks: [], revisions: [] };
    await turn.validate(v);
    return v;
  };
  const res = await runIncrementalBuild({ store, sources, sourceId: 's', ask });
  assert.equal(res.status, 'committed');
  const o = store.read().objects.f2;
  assert.deepEqual(o.fields.evidenceKinds, [{ seq: 2, kind: 'user-quote' }]);
  assert.equal(store.read().objects.task.fields.evidenceKinds, undefined, 'published objects are not rewritten');
});
