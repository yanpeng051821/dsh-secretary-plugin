import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { CognitiveStore } from '../src/store.mjs';
import { SessionNotebooks, notebookInput } from '../src/session-notebooks.mjs';
import { fixture, headerLine, physical, source, user, evidence } from './history-index-fixture.mjs';

const id = source.id;
const full = { sourceId: id, mode: 'full', authorized: true };
const incremental = { ...full, mode: 'incremental' };
const initial = '印刷图录要用什么纸？';
const message = (n, text) => ({ ...user(n, text), time: Date.UTC(2026, 7, 3, 16, 0, n) });
const section = '图录纸张';
function answer(data) {
  if (data.question) return { answer: data.rows.at(-1).body, refs: [data.rows.length] };
  if (data.notes) return { title: '图录印刷', lead: data.rows.at(-1).body.slice(-50), refs: [data.rows.length] };
  if (data.sections) return { chapters: [['印刷', section, data.sections.map(x => x.index)]] };
  return { sections: [{ title: section, body: data.rows.at(-1).body.slice(-50),
    refs: data.rows.map(x => x.index), facts: [] }] };
}

// The real index and notebook store are on disk. Only DSH persistence metadata and model I/O are simulated.
async function setup(t, events = [message(0, initial)]) {
  const dir = await mkdtemp(join(tmpdir(), 'secretary-notebooks-'));
  const h = { ...fixture(dir), calls: [], busy: false, reply: answer };
  t.after(async () => {
    await h.books?.dispose();
    h.store?.close();
    await rm(dir, { recursive: true, force: true });
  });
  h.write = rows => writeFile(h.file, headerLine + rows.map(physical).join(''));
  h.append = (...rows) => appendFile(h.file, rows.map(physical).join(''));
  await h.write(events);
  h.ctx.llm = {
    async *stream(req) {
      const data = JSON.parse(req.messages[0].content[0].text);
      h.calls.push({ req, data });
      const value = await h.reply(data, req);
      const text = typeof value === 'string' ? value : JSON.stringify(value);
      yield { type: 'text-delta', text: text.slice(0, 6) };
      yield { type: 'text-delta', text: text.slice(6) };
      yield { type: 'usage', usage: { inputTokens: 3, outputTokens: 5, cacheReadTokens: 7 } };
      yield { type: 'finish', reason: { kind: h.finish ?? 'stop' } };
    },
  };
  h.open = () => {
    h.store?.close();
    h.store = new CognitiveStore(join(dir, 'notes.sqlite'));
    if (!h.store.read().revision) h.store.commit({ expectedRevision: 0, operations: [
      { type: 'source.add', primary: true, source: { ...source, title: '图录制作' } },
      { type: 'source.add', source: { kind: 'archive', id: 'attachment', parentSourceId: id,
        title: '历史附件', locator: 'archive-only', archiveHash: 'a'.repeat(64) } },
      { type: 'settings.update', patch: { provider: 'other-provider', model: 'other-model', consent: true } },
    ] });
    h.books = new SessionNotebooks(h.store, h.sources, h.ctx, () => h.busy);
  };
  h.open();
  h.checkpoints = () => h.store.db.prepare('SELECT count(*) AS n FROM notebook_checkpoints').get().n;
  h.run = async (request = full, stage = 'published') => {
    const start = h.books.start(request);
    assert.equal(start.job.running, true);
    await h.books.active.promise;
    const result = h.books.status(id);
    assert.equal(result.job.running, false);
    assert.equal(result.job.stage, stage, result.job.message);
    return result;
  };
  return h;
}

test('只取会话正文，保留原序号、上海日期和完整长消息，排除混合工具参数', () => {
  const time = Date.UTC(2026, 7, 3, 16);
  const entries = [
    { message: null, evidence: { text: '工具返回' } },
    { message: { role: 'user', time: time / 1000, text: '摘要' }, userParts: ['a', 'b'] },
    { message: { role: 'assistant', time, text: '可见答复' },
      evidence: { text: '工具参数及推理' }, tool: { type: 'tool-call' } },
    { message: { role: 'assistant', time, text: '长文开头' }, evidence: { text: '长文开头和后续' } },
    { message: { role: 'evidence', time, text: '附件' } },
  ];
  const seen = [];
  const rows = notebookInput({ count: entries.length, get: n => entries[n], userPart(n, i, hash) {
    seen.push([n, i, hash]);
    return ['前半', '后半'][i];
  } });
  assert.deepEqual(seen, [[1, 0, 'a'], [1, 1, 'b']]);
  assert.deepEqual(rows, [
    { n: 2, day: '2026-08-04', name: '用户', body: '前半后半' },
    { n: 3, day: '2026-08-04', name: '助手', body: '可见答复' },
    { n: 4, day: '2026-08-04', name: '助手', body: '长文开头和后续' },
  ]);
});

test('真实历史索引分片还原后脱敏，仅从 DSH 官方 Flash 发送新会话请求', async t => {
  const text = '纸张'.repeat(2500) + ' 尾段确认 sk-testKEY123456 tar?token=fakeQuery' +
    ' Bearer fakeBearer password=hiddenPwd /Users/userA/hiddenWork/file.md /home/userB/hiddenDraft.txt' +
    ' https://private.invalid/doc?key=secretKey 10.21.12.43';
  const h = await setup(t, [evidence(0, { text: 'hiddenToolOutput' }), message(1, text)]);
  const status = await h.run({ ...full, provider: 'fake', model: 'fake' });
  assert.ok(h.calls.length >= 2);
  assert.equal(status.job.calls, h.calls.length);
  assert.equal(status.job.tokens, 15 * h.calls.length);
  assert.equal(new Set(h.calls.map(x => x.req.sessionId)).size, h.calls.length);
  for (const { req } of h.calls) {
    assert.equal(req.provider, 'deepseek-official');
    assert.equal(req.model, 'deepseek-flash');
    assert.equal(req.messages.length, 1);
    assert.equal(req.messages[0].role, 'user');
    assert.notEqual(req.sessionId, source.locator);
    assert.ok(req.signal instanceof AbortSignal);
    assert.doesNotMatch(JSON.stringify(req), /testKEY|fakeQuery|fakeBearer|hidden|userA|userB|private.invalid|secretKey|10\.21\.12\.43|imported-synthetic/);
  }
  assert.match(h.calls[0].data.rows[0].body, /尾段确认/);
  const doc = h.books.read(id).book.batches[0];
  assert.deepEqual(Object.values(doc.items)[0].refs, [2]);
  assert.equal(doc.cursor, 2);
  assert.equal(h.checkpoints(), 0);
});

test('未授权、非主会话、缺少全量版本或秘书正忙时不读取历史、不调用模型', async t => {
  const h = await setup(t);
  for (const authorized of [false, 1, 'true', undefined]) {
    assert.throws(() => h.books.start({ ...full, authorized }), { code: 'forbidden' });
  }
  assert.throws(() => h.books.start({ ...full, sourceId: 'attachment' }), { code: 'forbidden' });
  assert.throws(() => h.books.start({ ...full, sourceId: 'missing' }), { code: 'missing' });
  assert.throws(() => h.books.start(full, true), { code: 'forbidden' });
  assert.throws(() => h.books.start(incremental), { code: 'invalid' });
  assert.throws(() => h.books.setFollow(id, true), { code: 'invalid' });
  h.busy = true;
  assert.throws(() => h.books.start(full), { code: 'conflict' });
  assert.equal(h.books.read(id), null);
  assert.equal(h.io.metadataCalls, 0);
  assert.deepEqual(h.calls, []);
});

test('已导入的阅读样本只能浏览，不得覆盖或自动跟随', async t => {
  const h = await setup(t);
  const sample = { name: '历史样本', batches: [{ title: '只读历史', main: [], items: {}, batch: 1 }] };
  h.books.record(id, 'sample', sample, { sample: true });
  h.open();
  const saved = h.books.read(id);
  assert.equal(saved.sample, true);
  assert.deepEqual(saved.book, { ...sample, batches: [{ ...sample.batches[0], edited: false, editVersion: 0, reviewedIds: [], reviewVersion: 0 }] });
  assert.deepEqual(JSON.parse(h.store.db.prepare('SELECT document FROM notebook_editions').get().document), sample);
  for (const request of [full, incremental]) assert.throws(() => h.books.start(request), { code: 'forbidden' });
  assert.throws(() => h.books.setFollow(id, true), { code: 'invalid' });
  await h.books.tick(id);
  assert.equal(h.io.metadataCalls, 0);
  assert.equal(h.calls.length, 0);
  assert.deepEqual(h.books.read(id), saved);
});

test('无新增内容不生成新版本，增量续写当前系列，重新全量独立生成并保留旧稿', async t => {
  const h = await setup(t);
  const before = h.store.read();
  const first = await h.run();
  const initialBook = h.books.read(id);
  const count = h.calls.length;
  const same = await h.run(incremental, 'unchanged');
  assert.equal(same.job.calls, 0);
  assert.equal(same.rev, first.rev);
  assert.equal(h.calls.length, count);
  assert.deepEqual(h.books.read(id), initialBook);
  await h.append(message(1, '图录纸张改用铜版纸。'));
  const second = await h.run(incremental);
  const continued = h.books.read(id);
  assert.equal(continued.series, initialBook.series);
  assert.equal(second.summary.batch, 2);
  assert.deepEqual(continued.book.batches[0], initialBook.book.batches[0]);
  assert.match(JSON.stringify(continued.book.batches[1].items), /铜版纸/);
  const n = h.calls.length;
  const third = await h.run();
  const fresh = h.books.read(id);
  assert.ok(h.calls.length > n);
  assert.equal(third.job.reused, 0);
  assert.equal(third.summary.batch, 1);
  assert.notEqual(fresh.series, initialBook.series);
  assert.deepEqual(fresh.editions.map(e => e.size), [1, 2]);
  assert.deepEqual(h.books.read(id, continued.series).book, continued.book);
  assert.throws(() => h.books.read(id, 'missing'), { code: 'missing' });
  assert.deepEqual(h.store.read(), before);
});

test('单章也须通过最后的归纳才可发布，修复引用后只重试归纳', async t => {
  const h = await setup(t);
  h.reply = data => data.question ? { answer: initial, refs: [999] } : answer(data);
  const failed = await h.run(full, 'error');
  assert.equal(failed.rev, 0);
  assert.equal(h.books.read(id), null);
  assert.equal(h.calls.filter(x => x.data.question).length, 2);
  const spent = h.calls.length;
  h.open();
  h.reply = answer;
  const current = await h.run();
  assert.equal(current.job.run, failed.job.run);
  assert.equal(h.calls.length, spent + 1);
  assert.ok(h.calls.at(-1).data.question);
  const [original] = h.books.read(id).book.batches;
  const [first] = Object.values(original.items);
  assert.equal(original.synthesis, undefined);
  assert.equal(original.finalReview.answer, first.body);
  assert.deepEqual(original.finalReview.refs, [first.id]);
  assert.equal(original.receipt.calls, h.calls.length);
  assert.equal(h.checkpoints(), 0);
  const previous = h.calls.length;
  await h.append(message(1, '图录纸张改为铜版纸。'));
  await h.run(incremental);
  const [prior, updated] = h.books.read(id).book.batches;
  assert.deepEqual(prior, original);
  assert.equal(updated.synthesis, undefined);
  assert.match(updated.finalReview.answer, /铜版纸/);
  assert.equal(h.calls.slice(previous).filter(x => x.data.question).length, 1);
  assert.equal(updated.receipt.calls, h.calls.length - previous);
  assert.equal(h.calls.filter(x => x.data.chapters || x.data.choices).length, 0);
});

const paper = '图录内页与封面如何选纸？';
const binding = '图录如何装订？';
function printingAnswer(data) {
  if (data.chapters) return { groups: [{ title: '图录', topics: [
    { title: '印刷', questions: [paper, binding] },
  ] }] };
  if (data.choices) return { owners: data.rows.map(([, , title]) => title === '图录装订' ? 2 : 1) };
  if (data.question) return { answer: data.rows.map(row => row.body).join(' '), refs: data.rows.map(row => row.index) };
  if (data.sections) return { chapters: data.sections.map(x => ['图录', x.title, [x.index]]) };
  const result = answer(data);
  if (result.sections) result.sections[0].title = data.rows.at(-1).body.slice(0, 4);
  return result;
}

async function printingFixture(t) {
  const h = await setup(t, [
    message(0, '图录内页'.repeat(420) + '选用哑粉纸。'),
    message(1, '图录装订'.repeat(420) + '采用锁线装订。'),
    message(2, '图录封面选用白卡纸。'),
  ]);
  h.reply = printingAnswer;
  return h;
}

test('全量与增量发布前跨章归纳，末题失败保留前版，重试复用正文、目录及已完成的问答', async t => {
  const h = await printingFixture(t);
  const first = await h.run();
  const [doc] = h.books.read(id).book.batches;
  const [inside, spine, cover] = Object.values(doc.items);
  assert.equal(doc.main.flatMap(w => w.parts).length, 3);
  assert.equal(doc.finalReview, undefined);
  assert.equal(first.synthesisRun, first.job.run);
  assert.equal(first.summary.topics, 1);
  assert.equal(first.summary.questions, 2);
  assert.equal(h.books.status(id).summary.questions, 2);
  const questions = d => d.synthesis.groups[0].topics[0].questions;
  const [stock, method] = questions(doc);
  assert.deepEqual(stock.ids, [inside.id, cover.id]);
  assert.deepEqual(stock.refs, [inside.id, cover.id]);
  assert.match(stock.answer, /哑粉纸.*白卡纸/);
  assert.deepEqual(method.refs, [spine.id]);
  assert.equal(doc.receipt.calls, h.calls.length);
  const start = h.calls.length;
  await h.append(message(3, '图录封面改用再生纸。'));
  h.reply = data => data.question === binding ? { answer: '不应发布', refs: [999] } : printingAnswer(data);
  const error = await h.run(incremental, 'error');
  assert.equal(error.rev, first.rev);
  assert.equal(error.synthesisRun, first.synthesisRun);
  assert.deepEqual(h.books.read(id).book.batches, [doc]);
  const attempts = h.calls.slice(start).map(x => x.data);
  assert.equal(attempts.filter(data => data.context !== undefined && !data.draft).length, 1);
  assert.equal(attempts.filter(data => data.question === paper).length, 1);
  assert.equal(attempts.filter(data => data.question === binding).length, 2);
  const retry = h.calls.length;
  h.open();
  h.reply = printingAnswer;
  const next = await h.run(incremental);
  assert.equal(next.job.run, error.job.run);
  assert.equal(next.synthesisRun, next.job.run);
  assert.notEqual(next.synthesisRun, first.synthesisRun);
  assert.deepEqual(h.calls.slice(retry).map(x => x.data.question), [binding]);
  const [prior, updated] = h.books.read(id).book.batches;
  assert.deepEqual(prior, doc);
  assert.match(questions(updated)[0].answer, /哑粉纸.*再生纸/);
  assert.doesNotMatch(questions(updated)[0].answer, /白卡纸/);
  assert.equal(updated.receipt.calls, h.calls.length - start);
  assert.equal(updated.receipt.tokens, 15 * updated.receipt.calls);
  assert.equal(h.checkpoints(), 0);
  const done = h.calls.length;
  await h.run(incremental, 'unchanged');
  assert.equal(h.calls.length, done);
  assert.deepEqual(h.books.read(id).book.batches, [prior, updated]);
});

test('自动更新也必须归纳，写入归纳失败时整批回滚，重开后复用全部请求', async t => {
  const h = await printingFixture(t);
  const first = await h.run();
  const before = h.books.read(id);
  await h.append(message(3, '图录封面改用再生纸。'));
  h.store.db.exec(`CREATE TEMP TRIGGER fail_synthesis BEFORE INSERT ON notebook_syntheses
    BEGIN SELECT RAISE(ABORT, 'simulated synthesis write failure'); END`);
  h.books.setFollow(id, true);
  h.books.nextPoll = 0;
  await h.books.tick(id);
  await h.books.active.promise;
  const failure = h.books.status(id);
  assert.equal(failure.job.automatic, true);
  assert.equal(failure.job.stage, 'error');
  assert.equal(failure.follow, false);
  assert.equal(failure.rev, first.rev);
  assert.equal(failure.synthesisRun, first.synthesisRun);
  assert.deepEqual(h.books.read(id), before);
  const count = h.calls.length;
  h.open();
  const resumed = await h.run(incremental);
  assert.equal(resumed.job.run, failure.job.run);
  assert.equal(resumed.synthesisRun, resumed.job.run);
  assert.equal(h.calls.length, count);
  const [prior, updated] = h.books.read(id).book.batches;
  assert.deepEqual(prior, before.book.batches[0]);
  assert.match(updated.synthesis.groups[0].topics[0].questions[0].answer, /再生纸/);
});

test('暂停并重开 SQLite 后复用已完成步骤，不保存中断响应，不并发启动', async t => {
  const h = await setup(t);
  const blocked = Promise.withResolvers();
  h.reply = async (data, req) => {
    if (data.notes) {
      blocked.resolve();
      await new Promise(resolve => req.signal.addEventListener('abort', resolve, { once: true }));
    }
    return answer(data);
  };
  const started = h.books.start(full);
  assert.throws(() => h.books.start(full), { code: 'conflict' });
  await Promise.race([blocked.promise, h.books.active.promise]);
  assert.equal(h.books.status(id).job.stage, 'lead');
  const paused = await h.books.pause(id);
  assert.equal(paused.job.stage, 'paused');
  assert.equal(h.books.read(id), null);
  assert.equal(h.checkpoints(), 1);
  h.open();
  h.reply = answer;
  const resumed = await h.run();
  assert.equal(resumed.job.run, started.job.run);
  assert.equal(resumed.job.reused, 1);
  assert.equal(h.calls.filter(x => x.data.context !== undefined).length, 1);
  assert.equal(h.calls.filter(x => x.data.notes).length, 2);
  assert.equal(h.calls.filter(x => x.data.question).length, 1);
  assert.equal(h.checkpoints(), 0);
  assert.equal(h.books.read(id).book.batches.length, 1);
});

test('中断后只有同一次任务且输入未变的步骤可复用', async t => {
  const h = await setup(t);
  h.reply = data => {
    if (data.notes) throw Error('temporary');
    return answer(data);
  };
  const error = await h.run(full, 'error');
  assert.equal(h.checkpoints(), 1);
  // Simulate a process exiting before it released the active job.
  h.books.save(id, { ...error.job, running: true, stage: 'lead' }, true);
  h.open();
  assert.equal(h.books.status(id).job.stage, 'paused');
  assert.equal(h.books.status(id).follow, false);
  await h.append(message(1, '纸张方案撤回。'));
  h.reply = answer;
  const completed = await h.run();
  assert.equal(completed.job.reused, 0);
  assert.match(JSON.stringify(h.books.read(id).book), /撤回/);
});

test('尾部有新内容时按授权自动续写，模型截断则停用自动跟随并保留旧版', async t => {
  const h = await setup(t);
  await h.run();
  const first = h.books.read(id);
  assert.throws(() => h.books.setFollow(id, 'true'), { code: 'invalid' });
  h.books.setFollow(id, true);
  await h.append(message(1, '修改图录规格。'));
  h.finish = 'max-tokens';
  h.books.nextPoll = 0;
  await h.books.tick(id);
  assert.equal(h.books.status(id).job.automatic, true);
  await h.books.active.promise;
  const failed = h.books.status(id);
  assert.equal(failed.follow, false);
  assert.equal(failed.job.stage, 'error');
  assert.deepEqual(h.books.read(id), first);
  assert.equal(h.checkpoints(), 0);
  const count = h.calls.length;
  h.books.nextPoll = 0;
  await h.books.tick(id);
  assert.equal(h.calls.length, count);
  h.finish = 'stop';
  await h.run(incremental);
  assert.equal(h.books.read(id).book.batches.length, 2);
});

test('原始异常不可透出，增量失败不能覆盖旧稿，允许手动重试', async t => {
  const h = await setup(t);
  const first = await h.run();
  const old = h.books.read(id);
  await h.append(message(1, '纸张改用哑粉纸。'));
  h.reply = () => { throw Object.assign(Error('connection to fake.private with secretKey'), { code: 'configuration' }); };
  const failure = await h.run(incremental, 'error');
  assert.equal(failure.rev, first.rev);
  assert.doesNotMatch(JSON.stringify(failure), /fake.private|secretKey/);
  assert.deepEqual(h.books.read(id), old);
  h.reply = answer;
  await h.run(incremental);
  assert.match(JSON.stringify(h.books.read(id).book), /哑粉纸/);
});

test('两次无效答复不会永久污染后续人工重试', async t => {
  const h = await setup(t);
  h.reply = () => 'invalid-json';
  const {job} = await h.run(full, 'error');
  assert.match(job.message, /第 1 段/);
  assert.doesNotMatch(job.message, /上一版|上次笔记|已保存/);
  assert.equal(h.checkpoints(), 0);
  assert.equal(h.calls.length, 2);
  assert.equal(h.books.read(id), null);
  h.reply = answer;
  await h.run();
  assert.ok(h.calls.length > 2);
});

test('第二段两次核验失败只清除当前步骤，重开后从第二段重试', async t => {
  const h = await setup(t, [message(0, '图录纸张'.repeat(420)), message(1, '纸张定为白卡纸。')]);
  h.reply = data => data.rows?.[0].body.includes('白卡纸') ? 'invalid-json' : answer(data);
  const failed = await h.run(full, 'error');
  assert.equal(failed.rev, 0);
  assert.equal(failed.job.done, 1);
  assert.equal(failed.job.total, 2);
  assert.equal(failed.job.failedStage, 'read');
  assert.match(failed.job.message, /第 2 段.*前 1 段已保存/);
  assert.doesNotMatch(failed.job.message, /上一版|上次笔记/);
  assert.equal(h.checkpoints(), 2); // first segment and its review
  assert.equal(h.calls.length, 4);
  assert.equal(h.books.read(id), null);
  h.open();
  h.reply = answer;
  const resumed = await h.run();
  assert.equal(resumed.job.run, failed.job.run);
  assert.equal(resumed.job.reused, 2);
  assert.equal(h.calls[4].data.rows[0].body, '纸张定为白卡纸。');
  assert.equal(h.calls[4].req.system, h.calls[2].req.system);
  assert.equal(h.books.read(id).book.batches[0].segments.length, 2);
  assert.equal(h.checkpoints(), 0);
});

test('核验失败原因只接受已知分类，不能透传模型异常或伪造旧版', async t => {
  const h = await setup(t);
  for (const reason of ['json','format','references','support','length','coverage','private-key','constructor']){
    h.reply = () => { throw Object.assign(Error('secret-data'), { code:'invalid-output', reason }); };
    const {job} = await h.run(full, 'error');
    assert.equal(job.reason, ['private-key','constructor'].includes(reason) ? undefined : reason);
    if (reason === 'references') assert.match(job.message, /原文编号/);
    assert.doesNotMatch(JSON.stringify(job), /secret-data|private-key|constructor|上一版/);
  }
});

test('旧版首次整理失败时诚实提示没有进度，保留历史状态原件', async t => {
  const h = await setup(t);
  const old = { stage:'error', mode:'full', message:'生成的笔记未通过核验，保留上一版，请重试。' };
  h.books.save(id,old);
  const {job} = h.books.status(id);
  assert.match(job.message, /从头整理/);
  assert.doesNotMatch(job.message, /上一版/);
  assert.deepEqual(JSON.parse(h.store.db.prepare('SELECT status FROM notebook_jobs').get().status),old);
});

test('同一路径的历史在生成期间被改写时拒绝提交，已发布的版本仍可读', async t => {
  const h = await setup(t);
  await h.run();
  const old = h.books.read(id);
  await h.append(message(1, '新图录'));
  h.reply = async data => {
    if (data.notes) await h.write([message(0, '旧历史已被替换。'), message(1, '新图录')]);
    return answer(data);
  };
  await h.run(incremental, 'error');
  assert.deepEqual(h.books.read(id), old);
  const count = h.calls.length;
  h.reply = answer;
  await h.run(incremental, 'error');
  assert.equal(h.calls.length, count);
  assert.deepEqual(h.books.read(id), old);
});

test('生成过程中追加的新消息保留到下批，不能提前计入本次提交', async t => {
  const h = await setup(t);
  h.reply = async data => {
    if (data.notes && h.calls.filter(x => x.data.notes).length === 1) await h.append(message(1, '新方案待确认。'));
    return answer(data);
  };
  await h.run();
  const original = h.books.read(id).book.batches[0];
  assert.equal(original.cursor, 1);
  assert.doesNotMatch(JSON.stringify(original), /新方案/);
  h.reply = answer;
  await h.run(incremental);
  const [retained, next] = h.books.read(id).book.batches;
  assert.deepEqual(retained, original);
  assert.equal(next.cursor, 2);
  assert.match(JSON.stringify(next), /新方案/);
});

test('只有工具记录的来源不会调用模型或发布空稿', async t => {
  const h = await setup(t, [evidence(0, { text: '原始工具结果' })]);
  const failure = await h.run(full, 'error');
  assert.equal(failure.job.calls, 0);
  assert.equal(h.calls.length, 0);
  assert.equal(h.books.read(id), null);
});

test('目录连续两次遗漏小节时保留旧稿，重试须向模型请求新目录', async t => {
  const h = await setup(t);
  await h.run();
  const old = h.books.read(id);
  await h.append(message(1, '图录纸张改用再生纸。'));
  h.reply = data => data.sections ? { chapters: [] } : answer(data);
  const failed = await h.run(incremental, 'error');
  assert.equal(failed.job.failedStage, 'directory');
  assert.match(failed.job.message, /正文进度已保存.*上一版笔记已保留/);
  assert.equal(h.checkpoints(), 1);
  assert.equal(h.calls.filter(x => x.data.sections).length, 2);
  assert.deepEqual(h.books.read(id), old);
  h.reply = answer;
  const resumed = await h.run(incremental);
  assert.equal(resumed.job.reused, 1);
  assert.equal(h.calls.filter(x => x.data.sections).length, 3);
  assert.match(JSON.stringify(h.books.read(id).book), /再生纸/);
});

test('关闭自动跟随会取消正在进行的自动续写，旧稿和跟随设置在重开后仍然有效', async t => {
  const h = await setup(t);
  await h.run();
  const old = h.books.read(id);
  await h.append(message(1, '改用再生纸。'));
  h.books.setFollow(id, true);
  h.books.nextPoll = 0;
  const blocked = Promise.withResolvers();
  h.reply = async (data, req) => {
    blocked.resolve();
    await new Promise(resolve => req.signal.addEventListener('abort', resolve, { once: true }));
    return answer(data);
  };
  await h.books.tick(id);
  const task = h.books.active.promise;
  await Promise.race([blocked.promise, task]);
  assert.equal(h.books.status(id).job.running, true);
  h.books.setFollow(id, false);
  await task;
  assert.equal(h.calls.at(-1).req.signal.aborted, true);
  h.open();
  assert.equal(h.books.status(id).follow, false);
  assert.equal(h.books.status(id).job.stage, 'paused');
  assert.deepEqual(h.books.read(id), old);
});

test('SQLite 在写入版本后无法登记发布时回滚，恢复后只新增一版', async t => {
  const h = await setup(t);
  const first = await h.run();
  const old = h.books.read(id);
  await h.append(message(1, '改用再生纸。'));
  h.store.db.exec(`CREATE TEMP TRIGGER fail_status BEFORE UPDATE ON notebook_jobs
    WHEN json_extract(NEW.status, '$.stage') = 'published'
    BEGIN SELECT RAISE(ABORT, 'simulated write failure'); END`);
  const failed = await h.run(incremental, 'error');
  assert.equal(failed.rev, first.rev);
  assert.deepEqual(h.books.read(id), old);
  h.open();
  assert.deepEqual(h.books.read(id), old);
  await h.run(incremental);
  const current = h.books.read(id);
  assert.equal(current.book.batches.length, 2);
  assert.deepEqual(current.book.batches[0], old.book.batches[0]);
  assert.equal(h.checkpoints(), 0);
});

test('本机手工修改只在读取时叠加，增量生成不接收人工文本，只沿用身份和原文均未变化的小节', async t => {
  const h = await setup(t, [message(0, '图录纸张'.repeat(420)), message(1, '纸张定为白卡纸。')]);
  await h.run();
  const { series, book } = h.books.read(id);
  const [fixed, tail] = Object.values(book.batches[0].items);
  assert.ok(fixed && tail, '这次用两个分段检验稳定前缀与重写的末段');
  const payload = { sourceId: id, series, batch: 0, version: 0, changes: [
    { kind: 'document', title: '人工标题', lead: '人工导读' },
    { kind: 'item', id: fixed.id, title: '人工标记', body: '人工正文', day: '2026-09-15' },
    { kind: 'item', id: tail.id, body: '人工修订末段' },
  ] };
  const saved = h.books.edit(payload).doc;
  h.open();
  assert.deepEqual(h.books.read(id).book.batches[0], saved);
  assert.equal(h.books.status(id).summary.title, '人工标题');
  await h.append(message(2, '纸张改为铜版纸。'));
  await h.run(incremental);
  const [earlier, next] = h.books.read(id).book.batches;
  assert.deepEqual(earlier, saved);
  assert.equal(next.editVersion, 1);
  assert.equal(next.title, '人工标题');
  assert.match(next.lead, /铜版纸/);
  assert.deepEqual(next.items[fixed.id], earlier.items[fixed.id]);
  assert.match(next.items[tail.id].body, /铜版纸/);
  assert.doesNotMatch(JSON.stringify(h.calls), /人工/);
  const originals = h.store.db.prepare('SELECT document FROM notebook_editions').all();
  assert.doesNotMatch(JSON.stringify(originals), /人工/);
  h.books.edit({ sourceId: id, series, batch: 0, version: 1, reset: true });
  assert.deepEqual(h.books.read(id).book.batches[1], next);
  await h.run(full);
  const fresh = h.books.read(id).book.batches[0];
  assert.equal(fresh.edited, false);
  assert.equal(fresh.editVersion, 0);
  assert.doesNotMatch(JSON.stringify(fresh), /人工/);
  assert.deepEqual(h.books.read(id,series).book.batches[1], next);
});

test('估算不调用模型，预算暂停后可提高上限续跑，已用金额计入同次任务',async t=>{
  const h=await setup(t);
  const estimate=await h.books.estimate(full);
  assert.equal(estimate.segments,1);
  assert.ok(estimate.high>estimate.low&&estimate.low>0);
  assert.equal(h.calls.length,0);
  for(const value of [0,'1',-1,0.001,Infinity,NaN])assert.throws(()=>h.books.start({...full,budgetYuan:value}),{code:'invalid'});
  const pause=await h.run({...full,budgetYuan:0.01},'paused');
  assert.equal(pause.job.reason,'budget');
  assert.equal(h.calls.length,0);
  assert.equal(pause.follow,false);
  assert.equal((await h.books.estimate(full)).limitedTo,0.01);
  assert.equal((await h.books.estimate({...full,restart:true})).limitedTo,null);
  const next=await h.run({...full,budgetYuan:1});
  assert.equal(next.job.run,pause.job.run);
  assert.ok(next.job.cost.spent>0);
  assert.equal(next.job.cost.approximate,false);
  assert.equal(next.job.meter.calls,h.calls.length);
  assert.equal((await h.books.estimate(incremental)).segments,0);
});

test('只发一个首次请求确认可用，遇到官方额度不足立即停止，重开全量不复用旧回执',async t=>{
  const h=await setup(t, Array.from({length:500},(_,i)=>message(i,'图录纸张检查日期编号 '+i)));
  const stream=h.ctx.llm.stream;
  let count=0;
  h.ctx.llm.stream=async function*(){
    count++;
    yield {type:'finish',reason:{kind:'error',failure:{code:'QUOTA',message:'bad-private-key'}}};
  };
  const stopped=await h.run(full,'error');
  assert.equal(count,1);
  assert.match(stopped.job.message,/额度不足/);
  assert.doesNotMatch(JSON.stringify(stopped.job),/bad-private-key/);
  assert.equal(stopped.job.interruptions.QUOTA,1);
  h.ctx.llm.stream=stream;
  const next=await h.run({...full,restart:true});
  assert.notEqual(next.job.run,stopped.job.run);
  assert.equal(next.job.meter.calls,h.calls.length);
  assert.equal(next.job.reused,0);
  assert.throws(()=>h.books.start({...incremental,restart:true}),{code:'invalid'});
});

test('重复段共享同次运行中未返回的请求，顺序编号仍独立',async t=>{
  const h=await setup(t,Array.from({length:540},(_,i)=>message(i,'图录纸张'.repeat(16))));
  const doc=await h.run();
  const saved=h.books.read(id).book.batches[0];
  assert.ok(saved.segments.length>=5);
  assert.ok(doc.job.reused>=4);
  const calls=h.calls.filter(x=>x.data.context!==undefined&&!x.data.draft);
  assert.equal(new Set(calls.map(x=>JSON.stringify(x.data))).size,calls.length);
  assert.equal(Object.keys(saved.items).length,saved.segments.length);
  assert.deepEqual(saved.segments.flatMap(s=>s.ids),Object.values(saved.items).map(x=>x.id));
});

test('预算接近上限时保留已有正文，从目录继续不重复计费',async t=>{
  const h=await setup(t,[message(0,'图录纸张'.repeat(420)),message(1,'纸张定为白卡纸。')]);
  const stream=h.ctx.llm.stream;
  h.ctx.llm.stream=async function*(req){
    for await(const chunk of stream(req)){
      if(chunk.type==='usage')chunk.usage={inputTokens:1000000};
      yield chunk;
    }
  };
  const {job}=await h.run({...full,budgetYuan:3},'paused');
  assert.equal(job.reason,'budget');
  assert.ok(job.cost.spent>0&&job.cost.spent<=3);
  assert.equal(h.checkpoints(),h.calls.length);
  const used=h.calls.length;
  const estimate=await h.books.estimate(full);
  assert.equal(estimate.spent,job.cost.spent);
  assert.ok(estimate.high>estimate.spent);
  assert.equal((await h.books.estimate({...full,restart:true})).spent,0);
  assert.equal(h.calls.length,used);
  const resumed=await h.run({...full,budgetYuan:40});
  assert.equal(resumed.job.reused,used);
  assert.equal(resumed.job.meter.input,h.calls.length*1000000);
  assert.equal(resumed.job.cost.spent,h.books.read(id).book.batches[0].receipt.cost.spent);
});

test('增量按归属、问题及证据继承修改，问答调序不串项，人工文本不进模型', async t => {
  const h = await printingFixture(t);
  await h.run();
  const { series } = h.books.read(id);
  const base = { kind:'question', index:0, topic:0 };
  const saved = h.books.edit({ sourceId:id, series, batch:0, version:0, changes:[
    { ...base, question:0, answer:'人工修订的旧纸张' },
    { ...base, question:1, title:'人工装订标题', answer:'人工装订说明' },
  ] }).doc;
  await h.append(message(3, '图录封面改用再生纸。'));
  h.reply = data => {
    const reply = printingAnswer(data);
    if (data.chapters) reply.groups[0].topics[0].questions.reverse();
    if (data.choices) reply.owners = reply.owners.map(n => 3-n);
    return reply;
  };
  await h.run(incremental);
  h.open();
  const [earlier, next] = h.books.read(id).book.batches;
  assert.deepEqual(earlier, saved);
  const [bound, paper] = next.synthesis.groups[0].topics[0].questions;
  assert.equal(bound.title, '人工装订标题');
  assert.equal(bound.answer, '人工装订说明');
  assert.match(paper.answer, /再生纸/);
  assert.doesNotMatch(JSON.stringify(h.calls), /人工/);
  assert.doesNotMatch(JSON.stringify(h.store.db.prepare('SELECT content FROM notebook_syntheses').all()), /人工/);
});
