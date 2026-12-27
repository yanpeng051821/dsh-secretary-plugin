import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { CognitiveStore } from '../src/store.mjs';
import { SessionNotebooks } from '../src/session-notebooks.mjs';
import { source } from './history-index-fixture.mjs';

const id = source.id;
const mode = 'synthesis';
const series = 'print';
const questions = ['选择哪种纸张？', '如何装订？'];
const item = (at, title, body) => ({
  id: at * 100 + 1, at, day: '2026-12-0' + at, title, body, refs: [at], facts: [],
});
const edition = batch => ({
  title: '图录印刷', lead: '选择图录用纸和装订方式。', batch, until: '2026-12-06',
  main: [
    { title: '图录试印', parts: [{ title: '内页纸张与装订', ids: [101, 301] }] },
    { title: '图录复核', parts: [{ title: '封面纸张', ids: [601] }] },
  ],
  items: {
    101: item(1, '内页纸张', '图录内页选择哑粉纸，避免阅读时出现强烈反光。'),
    301: item(3, '图录装订', '图录采用锁线装订，方便读者摊开查看跨页图片。'),
    601: item(6, '封面纸张', '图录封面选择白卡纸，防止反复翻阅造成卷边。'),
  },
  checkpoint: { cursor: 12, fingerprint: 'private-fingerprint' },
  docFiles: [{ name: '内部说明.md', ids: [101], text: '附件私有正文' }],
  receipt: { run: 'original-generation', calls: 26, tokens: 54321 },
  warnings: [], history: [], support: [],
});

function answer(data) {
  if (data.chapters) return { groups: [{ title: '图录', topics: [{ title: '纸张', questions }] }] };
  if (data.choices) return { owners: data.rows.map(([, , title]) => title.includes('装订') ? 2 : 1) };
  return { answer: data.rows[0].body, refs: [1] };
}

// Use real on-disk editions, jobs and checkpoints. The model receives only synthetic notes.
async function setup(t) {
  const directory = await mkdtemp(join(tmpdir(), 'secretary-synthesis-'));
  const h = { calls: [], reads: 0, reply: answer };
  const sources = { fullIndex: { withSource() {
    h.reads++;
    assert.fail('归纳已有笔记无需读取会话');
  } } };
  const ctx = { llm: { async *stream(req) {
    const data = JSON.parse(req.messages[0].content[0].text);
    h.calls.push({ data, req });
    const reply = await h.reply(data, req);
    yield { type: 'text-delta', text: JSON.stringify(reply) };
    yield { type: 'usage', usage: h.usage ?? { inputTokens: 100, outputTokens: 50 } };
    yield { type: 'finish', reason: { kind: 'stop' } };
  } } };
  t.after(async () => {
    await h.books?.dispose();
    h.store?.close();
    await rm(directory, { recursive: true, force: true });
    assert.equal(h.reads, 0);
  });
  h.open = () => {
    h.store?.close();
    h.store = new CognitiveStore(join(directory, 'notes.sqlite'));
    if (!h.store.read().revision) h.store.commit({ expectedRevision: 0, operations: [
      { type: 'source.add', primary: true, source: { ...source, title: '图录制作' } },
    ] });
    h.books = new SessionNotebooks(h.store, sources, ctx);
  };
  h.open();
  h.books.record(id, series, edition(1));
  h.status = () => h.books.status(id);
  h.doc = () => h.books.read(id).book.batches.at(-1);
  h.estimate = (rev = h.status().rev) => h.books.estimate({ sourceId: id, mode, rev });
  h.request = async () => ({ sourceId: id, mode, quote: (await h.estimate()).quote, authorized: true, budgetYuan: 2 });
  h.run = async (stage = 'published', overrides = {}) => {
    const request = { ...await h.request(), ...overrides };
    assert.equal(h.books.start(request).job.running, true);
    await h.books.active.promise;
    const status = h.status();
    assert.equal(status.job.mode, mode);
    assert.equal(status.job.running, false);
    assert.equal(status.job.stage, stage, status.job.message);
    return status;
  };
  return h;
}

test('只归纳已保存的笔记，跨章关联原小节，独立计费并保留原版和编辑补丁', async t => {
  const h = await setup(t);
  h.books.edit({ sourceId: id, series, batch: 0, version: 0, changes: [
    { kind: 'document', title: '本地私有标题' },
    { kind: 'part', index: 0, part: 0, title: '本地私有章名' },
    { kind: 'item', id: 101, body: '本地私有正文' },
  ] });
  const before = h.doc();
  const { rev } = h.status();
  const plan = await h.estimate();
  assert.equal(plan.chapters, 2);
  assert.equal(plan.sections, 3);
  assert.ok(plan.low > 0 && Number.isFinite(plan.high) && plan.high >= plan.low);
  assert.ok(typeof plan.quote === 'string' && plan.quote.length);
  assert.equal(h.calls.length, 0);
  const status = await h.run();
  assert.equal(status.rev, rev);
  assert.equal(status.synthesisRun, status.job.run);
  assert.equal(h.calls.length, 4);
  for (const { req } of h.calls) {
    assert.equal(req.model, 'deepseek-flash');
    assert.equal(req.provider, 'deepseek-official');
    assert.doesNotMatch(JSON.stringify(req), /本地私有|附件私有|private-fingerprint|imported-synthetic|original-generation/);
  }
  h.open();
  assert.equal(h.status().synthesisRun, status.job.run);
  assert.equal(h.books.read(id).book.batches.length, 1);
  const { synthesis, ...original } = h.doc();
  assert.deepEqual(original, before);
  assert.equal(synthesis.receipt.run, status.job.run);
  assert.equal(synthesis.receipt.calls, h.calls.length);
  assert.equal(synthesis.receipt.tokens, 150 * h.calls.length);
  assert.ok(synthesis.receipt.cost.spent > 0);
  const entries = synthesis.groups[0].topics[0].questions;
  assert.deepEqual(entries.map(q => q.title), questions);
  assert.deepEqual(entries[0].ids, [101, 601]);
  assert.deepEqual(entries[1].ids, [301]);
  for (const q of entries) {
    assert.deepEqual(q.refs, [q.ids[0]]);
    assert.equal(q.answer, edition(1).items[q.refs[0]].body);
  }
});

test('只能手动授权当前版的归纳，拒绝伪造报价、旧版本和自动触发', async t => {
  const h = await setup(t);
  const request = await h.request();
  for (const authorized of [false, 1, 'true', undefined]) {
    assert.throws(() => h.books.start({ ...request, authorized }), { code: 'forbidden' });
  }
  for (const quote of [undefined, '', request.quote + 'x']) assert.throws(() => h.books.start({ ...request, quote }));
  h.books.setFollow(id, true);
  assert.throws(() => h.books.start(request, true));
  const { rev } = h.status();
  h.books.record(id, series, edition(2));
  await assert.rejects(h.estimate(rev));
  assert.throws(() => h.books.start(request));
  assert.equal(h.calls.length, 0);
  assert.equal(h.doc().synthesis, undefined);
});

test('新版本不会继承旧归纳，即使小节编号完全相同', async t => {
  const h = await setup(t);
  const { synthesisRun } = await h.run();
  h.books.record(id, series, edition(2));
  h.open();
  const [first, second] = h.books.read(id).book.batches;
  assert.equal(first.synthesis.receipt.run, synthesisRun);
  assert.equal(second.synthesis, undefined);
  assert.ok(!h.status().synthesisRun);
});

test('暂停后重新打开 SQLite，重发被打断的请求并复用已验证目录', async t => {
  const h = await setup(t);
  const blocked = Promise.withResolvers();
  h.reply = async (data, req) => {
    if (data.choices) {
      blocked.resolve();
      await new Promise(resolve => req.signal.addEventListener('abort', resolve, { once: true }));
    }
    return answer(data);
  };
  const request = await h.request();
  const started = h.books.start(request);
  await Promise.race([blocked.promise, h.books.active.promise]);
  assert.throws(() => h.books.start(request), { code: 'conflict' });
  const paused = await h.books.pause(id);
  assert.equal(paused.job.stage, 'paused');
  assert.equal(h.doc().synthesis, undefined);
  h.open();
  h.reply = answer;
  const resumed = await h.run();
  assert.equal(resumed.job.run, started.job.run);
  assert.ok(resumed.job.reused >= 1);
  assert.equal(h.calls.filter(x => x.data.chapters).length, 1);
  assert.equal(h.calls.filter(x => x.data.choices).length, 2);
});

test('首次请求的预留费用超过预算时不发送笔记', async t => {
  const h = await setup(t);
  const paused = await h.run('paused', { budgetYuan: 0.01 });
  assert.equal(paused.job.reason, 'budget');
  assert.equal(paused.job.calls, 0);
  assert.equal(h.calls.length, 0);
  assert.equal(h.doc().synthesis, undefined);
});

test('用量耗尽预算时在下一次请求前暂停，加预算后继续同一归纳任务', async t => {
  const h = await setup(t);
  // Simulate a provider reporting the whole allowance on the first call.
  h.usage = { inputTokens: 500000, outputTokens: 0 };
  const paused = await h.run('paused', { budgetYuan: 0.5 });
  assert.equal(paused.job.reason, 'budget');
  assert.equal(h.calls.length, 1);
  assert.equal(h.doc().synthesis, undefined);
  delete h.usage;
  const resumed = await h.run();
  assert.equal(resumed.job.run, paused.job.run);
  assert.equal(h.calls.filter(x => x.data.chapters).length, 1);
  assert.ok(h.doc().synthesis.receipt.cost.spent >= 0.5);
});

test('无效引用不得替换已发布的归纳，重试只请求失败的问题', async t => {
  const h = await setup(t);
  const first = await h.run();
  const before = h.doc();
  h.reply = data => data.question && data.rows[0].title.includes('装订')
    ? { answer: data.rows[0].body, refs: [999] } : answer(data);
  const failed = await h.run('error');
  assert.equal(failed.synthesisRun, first.synthesisRun);
  assert.deepEqual(h.doc(), before);
  const count = h.calls.length;
  h.open();
  h.reply = answer;
  const resumed = await h.run();
  assert.equal(resumed.job.run, failed.job.run);
  assert.notEqual(resumed.synthesisRun, first.synthesisRun);
  assert.equal(h.calls.length, count + 1);
  assert.match(h.calls.at(-1).data.rows[0].title, /装订/);
});

test('其他模式有暂停的断点时，归纳不得清掉任务或复用其回执', async t => {
  const h = await setup(t);
  const request = await h.request();
  const prior = { run: 'unrelated', stage: 'paused', mode: 'incremental', running: false };
  h.books.save(id, prior);
  h.store.db.prepare('INSERT INTO notebook_checkpoints VALUES (?,?,?,?)').run(id, prior.run, 'step', 'saved');
  assert.throws(() => h.books.start(request));
  assert.deepEqual(h.status().job, prior);
  assert.equal(h.store.db.prepare('SELECT answer FROM notebook_checkpoints WHERE run=?').get(prior.run).answer, 'saved');
  assert.equal(h.calls.length, 0);
});

test('生成期间发布了新批次，不得把过期的归纳挂到新版或旧版', async t => {
  const h = await setup(t);
  h.reply = data => {
    if (h.calls.length === 1) h.books.record(id, series, edition(2));
    return answer(data);
  };
  const failed = await h.run('error');
  const { batches } = h.books.read(id).book;
  assert.equal(batches.length, 2);
  assert.ok(batches.every(doc => !doc.synthesis));
  h.reply = answer;
  assert.equal((await h.estimate()).spent, 0);
  const current = await h.run();
  assert.notEqual(current.synthesisRun, failed.job.run);
  assert.equal(current.job.reused, 0);
  assert.equal(h.books.read(id).book.batches[0].synthesis, undefined);
  assert.equal(h.doc().synthesis.receipt.run, current.synthesisRun);
});

test('长笔记按问题跨主线归纳，600 章、2160 节完整且不重复地关联到 63 个问题', async t => {
  const h = await setup(t);
  const doc = edition(2);
  doc.main = ['课题甲', '课题乙', '课题丙'].map(title => ({ title, parts: [] }));
  doc.items = {};
  const names = Array.from({ length: 63 }, (_, i) => '图录第' + (i + 1) + '种纸张的印刷规则是什么？');
  let at = 0;
  for (let i = 0; i < 600; i++) {
    const part = { title: '章节' + (i + 1), ids: [] };
    for (let j = 0; j < (i < 360 ? 4 : 3); j++) {
      const n = ++at;
      const x = item(n, '纸张-' + (n % names.length + 1),
        '本次内页采用哑粉纸，防止摊开跨页时出现明显反光。校样序号为' + n + '。');
      x.day = '2024-01-02';
      doc.items[x.id] = x;
      part.ids.push(x.id);
    }
    doc.main[i % 3].parts.push(part);
  }
  h.books.record(id, series, doc);
  h.reply = data => {
    if (data.chapters) {
      const groups = doc.main.map((g, j) => ({
        title: g.title,
        topics: Array.from({ length: 3 }, (_, i) => {
          const start = j * 21 + i * 7;
          return { title: '工艺' + i, questions: names.slice(start, start + 7) };
        }),
      }));
      return { groups };
    }
    if (data.choices) return { owners: data.rows.map(([, , title]) => Number(title.split('-')[1])) };
    return answer(data);
  };
  const estimate = await h.estimate();
  assert.equal(estimate.chapters, 600);
  assert.equal(estimate.sections, 2160);
  const status = await h.run();
  assert.equal(status.job.calls, h.calls.length);
  assert.ok(h.calls.filter(x => x.data.choices).length > 1);
  const entries = h.doc().synthesis.groups.flatMap(g => g.topics.flatMap(topic => topic.questions));
  assert.deepEqual(entries.map(q => q.title), names);
  assert.deepEqual(entries.flatMap(q => q.ids).sort((a, b) => a - b), Object.keys(doc.items).map(Number));
  const workById = new Map(doc.main.flatMap(w => w.parts.flatMap(p => p.ids.map(k => [k, w.title]))));
  for (const [i, q] of entries.entries()) {
    assert.ok(q.ids.every(k => doc.items[k].title === '纸张-' + (i + 1)));
    assert.equal(new Set(q.ids.map(k => workById.get(k))).size, 3);
    assert.equal(q.answer, doc.items[q.refs[0]].body);
  }
});

test('旧版自动更新授权不包含整本审视，需重新确认，重开后记住新版授权', async t => {
  const h = await setup(t);
  h.store.db.prepare('INSERT INTO notebook_jobs(source,status,follow) VALUES(?,?,1)')
    .run(id, JSON.stringify({stage:'published',mode:'full'}));
  h.open();
  assert.equal(h.status().follow, false);
  assert.equal(h.status().followNeedsConsent, true);
  await h.books.tick(id);
  assert.equal(h.books.active == null, true);
  h.books.setFollow(id, true);
  h.open();
  assert.equal(h.status().follow, true);
  assert.equal(h.status().followNeedsConsent, undefined);
});

test('自动更新不接管任何暂停或失败的任务，不得清理断点或重置预算', async t => {
  const h = await setup(t);
  h.store.db.prepare('INSERT INTO notebook_checkpoints VALUES(?,?,?,?)').run(id,'pending','signature','saved');
  for(const task of ['full','incremental','synthesis']) for(const stage of ['paused','error']) {
    const job = {run:'pending',mode:task,stage,failedStage:'synthesis',calls:1000,budgetYuan:3};
    h.books.save(id,job,true);
    h.books.nextPoll=0;
    await h.books.tick(id);
    assert.throws(() => h.books.start({sourceId:id,mode:'incremental',authorized:true},true),{code:'forbidden'});
    h.books.setFollow(id,false);
    assert.throws(() => h.books.setFollow(id,true),{code:'conflict'});
    assert.deepEqual(h.status().job,job);
    assert.equal(h.store.db.prepare('SELECT answer FROM notebook_checkpoints WHERE source=?').get(id).answer,'saved');
  }
});

test('整本审视拒绝无依据的状态和占位符，保留已保存的原笔记', async t => {
  const h = await setup(t);
  const before = h.doc();
  for(const invalid of ['通过','N/A','---','[REDACTED]']) {
    h.reply = data => data.question ? {answer:invalid,refs:[1]} : answer(data);
    await h.run('error');
    assert.deepEqual(h.doc(), before);
  }
  h.reply = answer;
  await h.run();
  assert.ok(h.doc().synthesis);
});

test('同版重新整理使旧编辑窗口过期。手工修改后，旧报价也不能覆盖成稿', async t => {
  const h = await setup(t);
  await h.run();
  const edit = { sourceId:id, series, batch:0, version:h.doc().editVersion, changes:[
    { kind:'question', index:0, topic:0, question:0, answer:'人工补充说明' },
  ] };
  await h.run();
  assert.throws(() => h.books.edit(edit), { code:'conflict' });
  const request = await h.request();
  const calls = h.calls.length;
  const saved = h.books.edit({ ...edit, version:h.doc().editVersion }).doc;
  assert.throws(() => h.books.start(request), { code:'conflict' });
  await assert.rejects(h.estimate(), { code:'conflict' });
  assert.equal(h.calls.length, calls);
  assert.deepEqual(h.doc(), saved);
  const cleared = h.books.edit({ ...edit, changes:[], version:saved.editVersion, reset:true }).doc;
  const current = h.status().synthesisRun;
  h.reply = data => {
    if (data.chapters) h.books.edit({ ...edit, version:cleared.editVersion });
    return answer(data);
  };
  const failure = await h.run('error');
  assert.equal(failure.synthesisRun, current);
  assert.equal(h.doc().synthesis.groups[0].topics[0].questions[0].answer, '人工补充说明');
});
