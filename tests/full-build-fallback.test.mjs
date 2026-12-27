import test from 'node:test';
import assert from 'node:assert/strict';
import { CognitiveStore } from '../src/store.mjs';
import { runFullBuild } from '../src/full-build.mjs';
import { openFullAgent } from '../src/full-build-agent.mjs';

function rig() {
  const store = new CognitiveStore(':memory:');
  store.commit({ expectedRevision: 0, operations: [{ type: 'source.add',
    source: { id: 'test', kind: 'dsh', title: 'Test', locator: 'imported-test' }, primary: true }] });
  const rows = ['先做甲', '回执正文', '后来改乙'];
  const target = { cursor: 2, fingerprint: 'snapshot' };
  const sources = {
    async tail() { return target; },
    async validate() {},
    async fullUserPage(s, { seq: i }) {
      const seq = i === 0 ? 0 : 2;
      return { next: { seq: seq + 1, part: 0 }, done: seq === 2,
        items: [{ seq, part: 0, complete: true, text: rows[seq] }],
        directory: i === 1 ? [{ seq: 1, type: 'tool-result' }] : [] };
    },
    async evidence(s, seq) { return { seq, text: rows[seq] }; },
  };
  return { store, sources, sourceId: 'test', target, rows };
}

const bad = () => { const e = new Error('same rule'); e.details = { rule: 'draft-bindings' }; return e; };

test('repeating one rule ends the turn and uses the host fallback draft', async () => {
  const tools = new Map(), hooks = new Map(), events = [];
  let idle = 0;
  const sid = 'cognitive-secretary-fuse';
  const ctx = { agents: { async create(opts) {
    opts.setup({ tools: { restrict() {}, register: t => tools.set(t.name, t) },
      systemPrompt: { section() {} }, on: (k, f) => hooks.set(k, f) });
    return { dispose: async () => {}, agent: { followup() {}, steer() {}, cancel() {},
      async whenIdle() {
        while (idle < 2) {
          idle++;
          if (idle < 2) await assert.rejects(() => tools.get('full_save').execute({ bad: true }, { concludeTurn() {} }), /same rule/);
          else assert.match((await tools.get('full_save').execute({ bad: true }, { concludeTurn() {} })).text, /保守交付/);
        }
        hooks.get('session/event')({ id: sid }, { type: 'turn/end', data: { reason: { kind: 'completed' } } });
      } } };
  } } };
  let trigger = null;
  const agent = await openFullAgent(ctx, { cwd: '.', model: {}, sessionId: sid, createUserMessage: m => m,
    trace: e => events.push(e) });
  try {
    const v = await agent.ask({ stage: 'fill', instruction: 'x', input: {}, validate() { throw bad(); },
      fallback: t => { trigger = t; return { note: '保守交付' }; } });
    assert.deepEqual(v, { note: '保守交付' });
    assert.deepEqual(trigger?.rule, 'draft-bindings');
    assert.equal(trigger?.attempts, 2);
    assert.equal(events.filter(e => e.event === 'rejected').length, 2);
    assert.equal(events.filter(e => e.event === 'rule-fuse').length, 1);
    assert.equal(events.filter(e => e.event === 'fallback-delivery').length, 1);
  } finally { await agent.dispose(); }
});

test('conservative delivery passes the same gate and still commits once', async t => {
  const r = rig(); t.after(() => r.store.close());
  const events = [];
  let used = false;
  const ask = async turn => {
    if (turn.stage === 'briefing') return null;
    if (turn.stage === 'timeline') return { items: (await turn.readUsers(1)).items.map(u => ({ title: u.text, refs: [u.seq] })) };
    if (turn.stage === 'skeleton') return { tasks: [{ id: 't', title: '任务', summary: '目标', refs: [0, 2] }] };
    if (turn.stage === 'fill') {
      used = true;
      return await turn.fallback({ rule: 'draft-bindings', attempts: 2, reason: '重复拒稿' });
    }
    return { note: '已复核', remove: [], tasks: [], facts: [], links: [] };
  };
  const job = await runFullBuild({ ...r, ask, onEvent: e => events.push(e) });
  assert.equal(used, true);
  assert.equal(job.status, 'finished');
  assert.equal(job.revision, 2);
  assert.equal(r.store.read().sources.test.cursor, 2);
  assert.equal(r.store.db.prepare("select count(*) n from commits where actor='secretary'").get().n, 1);
  const fallback = events.find(e => e.event === 'fallback-delivery');
  assert.ok(fallback && fallback.stage === 'fill' && fallback.minimal === true);
  const published = events.find(e => e.kind === 'published');
  assert.equal(published?.partial, 1, 'publication is marked partial, not silently complete');
  assert.ok(Array.isArray(job.partialDelivery) && job.partialDelivery.length === 1);
  const table = r.store.db.prepare('select json from full_build_receipts').all().map(x => JSON.parse(x.json));
  assert.ok(table.some(x => x.kind === 'fallback-delivery'));
});

test('a dispatch that cannot be delivered reports a structured failure', async t => {
  const r = rig(); t.after(() => r.store.close());
  const events = [];
  const ask = async turn => {
    if (turn.stage === 'briefing') return null;
    if (turn.stage === 'timeline') return { items: (await turn.readUsers(1)).items.map(u => ({ title: u.text, refs: [u.seq] })) };
    throw Error('no conservative delivery for rule draft-bindings');
  };
  await assert.rejects(() => runFullBuild({ ...r, ask, onEvent: e => events.push(e) }), /no conservative delivery/);
  const failure = events.find(e => e.event === 'failure');
  assert.ok(failure, 'failure event emitted');
  for (const key of ['cursor', 'code', 'reason', 'issued', 'userMessages', 'partialDelivery', 'readSpend'])
    assert.ok(Object.hasOwn(failure, key), 'structured field ' + key);
  assert.equal(r.store.read().revision, 1, 'no half-published graph');
});

// Uniform conservative delivery for endings other than a repeated rule.
function endingHarness({ idle, sid }) {
  const tools = new Map(), hooks = new Map(), events = [];
  const ctx = { agents: { async create(opts) {
    opts.setup({ tools: { restrict() {}, register: t => tools.set(t.name, t) },
      systemPrompt: { section() {} }, on: (k, f) => hooks.set(k, f) });
    return { dispose: async () => {}, agent: { followup() {}, steer() {}, cancel() {}, whenIdle: idle } };
  } } };
  return { ctx, tools, hooks, events };
}

async function runEnding({ idle, extra = {}, sid = 'cognitive-secretary-ending' }) {
  const h = endingHarness({ idle, sid });
  let trigger = null;
  const agent = await openFullAgent(h.ctx, { cwd: '.', model: {}, sessionId: sid,
    createUserMessage: m => m, trace: e => h.events.push(e) });
  try {
    const v = await agent.ask({ stage: 'fill', instruction: 'x', input: {},
      validate() {}, fallback: t => { trigger = t; return { note: '保守交付' }; }, ...extra });
    return { v, trigger, events: h.events };
  } finally { await agent.dispose(); }
}

test('no submission at all still yields the host conservative draft', async () => {
  const { v, trigger, events } = await runEnding({ idle: async () => {} });
  assert.deepEqual(v, { note: '保守交付' });
  assert.equal(trigger?.rule, 'no-artifact');
  assert.ok(events.some(e => e.event === 'fallback-delivery'));
});

test('a model-request error hands the dispatch to conservative delivery', async () => {
  const { v, trigger } = await runEnding({ idle: async () => { throw Error('transport interrupted'); } });
  assert.deepEqual(v, { note: '保守交付' });
  assert.equal(trigger?.rule, 'model-request');
  assert.match(trigger?.reason, /transport interrupted/);
});

test('a stage deadline hands the dispatch to conservative delivery', async () => {
  const signal = AbortSignal.timeout(30);
  const { v, trigger } = await runEnding({ idle: () => new Promise(r => setTimeout(r, 90)), extra: { signal } });
  assert.deepEqual(v, { note: '保守交付' });
  assert.equal(trigger?.rule, 'timeout');
});

test('without a host fallback the original failure is preserved', async () => {
  const h = endingHarness({ idle: async () => { throw Error('transport interrupted'); } });
  const agent = await openFullAgent(h.ctx, { cwd: '.', model: {},
    sessionId: 'cognitive-secretary-ending', createUserMessage: m => m });
  try {
    await assert.rejects(() => agent.ask({ stage: 'fill', instruction: 'x', input: {}, validate() {} }), /transport interrupted/);
  } finally { await agent.dispose(); }
});
