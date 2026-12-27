import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import JSZip from 'jszip';
import { getStudio } from '../src/notebook-studios.mjs';
import { exportNotebook } from '../src/session-notebook-export.mjs';
import { inheritEdits } from '../src/session-notebook-edits.mjs';
import { SessionNotebooks } from '../src/session-notebooks.mjs';

const edition = batch => ({
  title: '校对记录', lead: '在北馆做试验。', batch, leadRefs: [2],
  main: [{ title: '预约', parts: [{ title: '首周', ids: [201] }, { title: '次周', ids: [301] }] }],
  items: {
    201: { id: 201, at: 2, day: '2026-12-20', title: '开放日', body: '周五对外开放。', refs: [2],
      facts: [{ day: '2026-12-20', body: '原始记录', refs: [2] }] },
    301: { id: 301, at: 3, day: '2026-12-22', title: '回访', body: '尚未确认。', refs: [3], facts: [] },
  },
});
function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const books = new SessionNotebooks({ db, read: () => ({ sources: { test: {}, other: {}, archive: {} } }) });
  books.record('test', 'v1', edition(1));
  books.record('test', 'v1', edition(2));
  books.record('test', 'v2', edition(1));
  books.record('other', 'v1', edition(1));
  books.record('archive', 'v1', { batches: [edition(1), edition(2)], full: edition(3) }, { sample: true });
  return books;
}
const args = { sourceId: 'test', series: 'v1', batch: 0, version: 0 };
const patch = [
  { kind: 'document', title: '校订稿', lead: '首周限量预约。' },
  { kind: 'main', index: 0, title: '北馆试点' },
  { kind: 'part', index: 0, part: 1, title: '开放后' },
  { kind: 'item', id: 201, title: '本周开放名额', body: '第一行。\r\n\r\n第二行。', day: '2028-02-29' },
];

test('编辑标题、章节、正文和日期后，阅读、导出、画布和 Markdown 的初始标题一致', async t => {
  const books = fixture(t);
  const { doc } = books.edit({ ...args, changes: patch });
  assert.equal(doc.editVersion, 1);
  assert.equal(doc.edited, true);
  assert.equal(doc.lead, '首周限量预约。');
  assert.equal(doc.main[0].title, '北馆试点');
  assert.equal(doc.main[0].parts[1].title, '开放后');
  assert.deepEqual(doc.items[201].refs, [2]);
  assert.deepEqual(doc.items[201].facts, edition(1).items[201].facts);
  assert.equal(doc.items[201].body, '第一行。\n\n第二行。');
  const visible = books.read('test', 'v1').book.batches[0];
  assert.deepEqual(visible, doc);
  const md = (await exportNotebook(visible, 'md')).toString();
  const archive = await JSZip.loadAsync(await exportNotebook(visible, 'xmind'));
  const xm = await archive.file('content.json').async('string');
  const { tree } = getStudio(books, { ...args, mode: 'simple' });
  const { markdown } = getStudio(books, { ...args, mode: 'markmap' });
  for (const s of [md, xm, JSON.stringify(tree), markdown]) {
    for (const text of ['校订稿', '北馆试点', '开放后', '02/29 · 本周开放名额']) assert.ok(s.includes(text), text);
  }
  for (const s of [md, xm, JSON.stringify(tree)]) assert.match(s, /第二行。/);
  assert.deepEqual(JSON.parse(books.db.prepare('SELECT document FROM notebook_editions WHERE rev=1').get().document), edition(1));
  assert.equal(books.status('test').summary.title, '校对记录');
  for (const doc of [books.read('test', 'v1').book.batches[1], books.read('test', 'v2').book.batches[0],
    books.read('other', 'v1').book.batches[0]]) assert.equal(doc.edited, false);
});

test('样本全量与增量可独立校订，恢复原稿保留版本号，拒绝旧窗口覆盖', t => {
  const books = fixture(t);
  const sample = { ...args, sourceId: 'archive', batch: -1 };
  const full = books.edit({ ...sample, changes: patch }).doc;
  const edit = { ...sample, batch: 1 };
  books.edit({ ...edit, changes: [{ kind: 'document', title: '最新批', lead: '' }] });
  assert.equal(books.status('archive').summary.title, '最新批');
  const { book } = books.read('archive');
  assert.deepEqual(book.full, full);
  assert.equal(book.batches[1].lead, '');
  assert.equal(book.batches[0].edited, false);
  assert.throws(() => books.edit({ ...sample, changes: patch }), { code: 'conflict' });
  assert.throws(() => books.edit({ ...sample, reset: true }), { code: 'conflict' });
  const update = books.edit({ ...sample, version: 1, changes: [
    { kind: 'item', id: 201, title: '开放日' },
    { kind: 'item', id: 201, body: '保留其他改动。' },
  ] }).doc;
  assert.equal(update.items[201].title, '开放日');
  assert.equal(update.items[201].day, '2028-02-29');
  assert.equal(update.title, '校订稿');
  const reset = books.edit({ ...sample, version: 2, reset: true }).doc;
  assert.deepEqual(reset, { ...edition(3), edited: false, editVersion: 3, reviewedIds: [], reviewVersion: 0 });
  for (const version of [0, 1, 2]) assert.throws(() => books.edit({ ...sample, version, changes: patch }), { code: 'conflict' });
  assert.equal(books.read('archive').book.batches[1].title, '最新批');
});

test('只接受现有版本、合法字段与实际日期。非法操作不会部分写入，也不会改动证据或回执', t => {
  const books = fixture(t);
  const original = books.read('test', 'v1');
  const item = { kind: 'item', id: 201, title: '新标题' };
  for (const bad of [
    null, {}, { ...item, refs: [88] }, { ...item, facts: [] }, { ...item, at: 0 }, { ...item, id: '201' },
    { ...item, day: '2026-02-29' }, { ...item, day: '2024-04-31' }, { ...item, id: 1 }, { ...item, body: ' ' },
    { ...item, title: ' ' }, { ...item, title: 'a\nb' }, { ...item, title: 'a'.repeat(201) },
    { ...item, body: [] }, { kind: 'part', index: 0, part: 2, title: '不存在' },
    { kind: 'main', index: -1, title: '主线' }, { kind: 'document', checkpoint: {} }, { kind: 'document', receipt: {} },
    JSON.parse('{"kind":"document","title":"篡改","__proto__":{"x":true}}'),
  ]) assert.throws(() => books.edit({ ...args, changes: [...patch, bad] }), { code: 'invalid' });
  for (const props of [
    { batch: -1 }, { batch: 2 }, { batch: '0' }, { sourceId: 'missing' }, { series: 'missing' }, { series: '' },
    { reset: true }, { changes: [] }, { version: -1 }, { version: 1.2 }, { doc: {} },
  ]) assert.throws(() => books.edit({ ...args, changes: patch, ...props }));
  assert.deepEqual(books.read('test', 'v1'), original);
  assert.equal(books.db.prepare('SELECT count(*) AS n FROM notebook_edits').get().n, 0);
});

test('有意改名的独立章节在导出和画布里保留，恢复后按生成稿折叠冗余层级', async t => {
  const books = fixture(t);
  const raw = edition(1);
  raw.main[0].parts.pop();
  delete raw.items[301];
  books.record('test', 'single', raw);
  const section = { ...args, series: 'single' };
  const { doc } = books.edit({ ...section, changes: [{ kind: 'part', index: 0, part: 0, title: '校订后的章节' }] });
  assert.match((await exportNotebook(doc, 'md')).toString(), /### 校订后的章节/);
  const draft = () => getStudio(books, { ...section, mode: 'simple' }).tree;
  assert.equal(draft().children[0].children[0].data.text, '校订后的章节');
  books.edit({ ...section, version: 1, reset: true });
  assert.equal(draft().children[0].data.text, '12/20 · 开放日');
});

test('复核进度隔离到小节和批次。过期确认、过期修订均被拒绝', t=>{
  const b=fixture(t),doc=()=>b.read('test','v1').book.batches[0];
  const item={...args,id:201,checked:true,editVersion:0};
  assert.throws(()=>b.review({...item,id:91}));
  assert.throws(()=>b.review({...item,checked:'false'}));
  assert.deepEqual(b.review(item),{reviewedIds:[201],version:1});
  assert.throws(()=>b.review(item),/进度/);
  assert.throws(()=>b.edit({...args,reviewVersion:0,changes:patch}),/进度/);
  assert.equal(doc().editVersion,0);
  b.review({...item,id:301,version:1});
  assert.deepEqual(doc().reviewedIds,[201,301]);
  assert.deepEqual(b.read('test','v1').book.batches[1].reviewedIds,[]);
  assert.deepEqual(b.read('other','v1').book.batches[0].reviewedIds,[]);
  const edited=b.edit({...args,changes:[patch.at(-1)],reviewVersion:2}).doc;
  assert.deepEqual(edited.reviewedIds,[301]);
  assert.throws(()=>b.review({...item,version:3}),/进度/);
  const undo=b.review({...item,id:301,checked:false,version:3,editVersion:1});
  assert.deepEqual(undo.reviewedIds,[]);
  b.review({...item,version:4,editVersion:1});
  assert.deepEqual(b.edit({...args,version:1,changes:[patch[1]]}).doc.reviewedIds,[]);
  b.review({...item,sourceId:'archive',batch:-1});
  assert.deepEqual(b.read('archive','v1').book.full.reviewedIds,[201]);
  assert.deepEqual(b.read('archive','v1').book.batches[0].reviewedIds,[]);
});

const topicEdits = [
  { kind: 'group', index: 0, title: '开放安排' },
  { kind: 'topic', index: 0, topic: 0, title: '开放条件' },
  { kind: 'question', index: 0, topic: 0, question: 0, title: '哪天开放？', answer: '周五开放。\r\n核对预约。' },
];
function installTopics(books) {
  const original = { groups: [{ title: '试点', topics: [{ title: '预约', questions: [
    { title: '何时开放？', answer: '周五。', ids: [201, 301], refs: [201] },
  ] }] }], receipt: { calls: 1 } };
  books.db.prepare('INSERT INTO notebook_syntheses VALUES(1,?,?)').run('review', JSON.stringify(original));
  return original;
}

test('成稿可编辑方向、专题和问答。导出和新画布共用这些修改，恢复只影响成稿', async t => {
  const books = fixture(t);
  const prior = books.edit({ ...args, changes: [{ kind: 'document', lead: '原有本地导读' }, patch[1], patch[3]] }).doc;
  books.review({ ...args, id: 201, checked: true, editVersion: prior.editVersion });
  const original = installTopics(books);
  const read = () => books.read('test', 'v1').book.batches[0];
  assert.equal(read().edited, false);
  const { doc } = books.edit({ ...args, version: prior.editVersion, changes: [
    { kind: 'document', title: '预约须知' }, ...topicEdits,
  ] });
  assert.deepEqual(doc, read());
  assert.equal(doc.edited, true);
  assert.deepEqual(doc.reviewedIds, [201]);
  const q = doc.synthesis.groups[0].topics[0].questions[0];
  assert.deepEqual(q.ids, [201, 301]);
  assert.deepEqual(q.refs, [201]);
  assert.equal(q.answer, '周五开放。\n核对预约。');
  assert.deepEqual(q.editedFields, ['title', 'answer']);
  const md = (await exportNotebook(doc, 'md', 'synthesis')).toString();
  const archive = await JSZip.loadAsync(await exportNotebook(doc, 'xmind', 'synthesis'));
  const xm = await archive.file('content.json').async('string');
  const { tree } = getStudio(books, { ...args, mode: 'simple' });
  const { markdown } = getStudio(books, { ...args, mode: 'markmap' });
  for (const output of [md, xm, JSON.stringify(tree), markdown]) {
    for (const title of ['预约须知', ...topicEdits.map(c => c.title)]) assert.ok(output.includes(title));
    assert.doesNotMatch(output, /原有本地导读|北馆试点|原始记录|本周开放名额/);
  }
  for (const output of [md, xm, JSON.stringify(tree)]) assert.match(output, /核对预约/);
  assert.deepEqual(JSON.parse(books.db.prepare('SELECT content FROM notebook_syntheses').get().content), original);
  assert.throws(() => books.edit({ ...args, version: prior.editVersion, reset: true }), { code: 'conflict' });
  const reset = books.edit({ ...args, version: doc.editVersion, reset: true }).doc;
  assert.equal(reset.edited, false);
  assert.deepEqual(reset.synthesis, original);
  assert.equal(reset.title, prior.title);
  assert.equal(reset.lead, prior.lead);
  assert.deepEqual(reset.main, prior.main);
  assert.deepEqual(reset.items, prior.items);
  assert.deepEqual(reset.reviewedIds, [201]);
});

test('成稿编辑拒绝不存在的问答、非法下标和证据字段，整次写入一并撤销', t => {
  const books = fixture(t);
  assert.throws(() => books.edit({ ...args, changes: topicEdits }), { code: 'invalid' });
  const original = installTopics(books);
  for (const bad of [
    { index: 1 }, { index: -1 }, { topic: 2 }, { topic: [] }, { question: -1 }, { question: '0' },
    { question: 0.1 }, { title: '第一行\n第二行' }, { answer: '' }, { answer: 'a'.repeat(100001) },
    { refs: [301] }, { ids: [] }, { receipt: {} }, { body: '原始证据' }, { kind: 'group' },
  ]) {
    const changes = [topicEdits[0], { ...topicEdits[2], ...bad }];
    assert.throws(() => books.edit({ ...args, changes }), { code: 'invalid' });
  }
  const doc = books.read('test', 'v1').book.batches[0];
  assert.deepEqual(doc.synthesis, original);
  assert.equal(doc.editVersion, 0);
});

function shortEdition(batch) {
  const doc = edition(batch);
  doc.main[0].parts = [{ title: '试点', ids: [201, 301] }];
  doc.finalReview = { answer: '周五开放，尚待回访。', refs: [201, 301] };
  return doc;
}

test('单章结论与导读分别保存，导出和画布使用同一结论，禁止编辑依据或为旧版伪造结论', async t => {
  const books = fixture(t);
  const short = { ...args, series: 'short' };
  const raw = shortEdition(1);
  const edit = { kind: 'conclusion', answer: '本周五开放。\r\n请核实回访。' };
  books.record('test', short.series, raw);
  assert.throws(() => books.edit({ ...args, changes: [edit] }), { code: 'invalid' });
  books.record('test', 'legacy', { ...raw, finalReview: undefined });
  books.record('test', 'mixed', { ...raw, synthesis: installTopics(books) });
  books.record('test', 'multiple', { ...edition(1), finalReview: raw.finalReview });
  for (const series of ['legacy', 'mixed', 'multiple']) {
    assert.throws(() => books.edit({ ...args, series, changes: [edit] }), { code: 'invalid' });
  }
  for (const invalid of [{ answer: ' ' }, { answer: 1 }, { title: '原稿' }, { refs: [301] }, { index: 0 }]) {
    assert.throws(() => books.edit({ ...short, changes: [{ ...edit, ...invalid }] }), { code: 'invalid' });
  }
  const { doc } = books.edit({ ...short, changes: [edit] });
  assert.equal(doc.edited, true);
  assert.equal(doc.lead, raw.lead);
  assert.deepEqual(doc.finalReview, { answer: '本周五开放。\n请核实回访。', refs: [201, 301], edited: true, editedFields: ['answer'] });
  assert.deepEqual(books.read('test', short.series).book.batches[0], doc);
  const md = await exportNotebook(doc, 'md', 'final');
  const archive = await JSZip.loadAsync(await exportNotebook(doc, 'xmind', 'final'));
  const { tree } = getStudio(books, { ...short, mode: 'simple' });
  for (const output of [md.toString(), await archive.file('content.json').async('string'), tree.data.note]) {
    assert.match(output, /请核实回访/);
    assert.doesNotMatch(output, /尚待回访/);
  }
  const reset = books.edit({ ...short, version: doc.editVersion, reset: true }).doc;
  assert.equal(reset.edited, false);
  assert.deepEqual(reset.finalReview, raw.finalReview);
  const rev = books.db.prepare('SELECT rev FROM notebook_editions WHERE source=? AND series=?').get(short.sourceId, short.series).rev;
  assert.deepEqual(books.previous('test', 'incremental', rev), raw);
});

test('单章结论只随原始结论、引用编号和引用内容均未变化的增量版本继承', t => {
  const books = fixture(t);
  const changes = [{ kind: 'conclusion', answer: '本地校订' }];
  const cases = [() => {}, d => d.finalReview.answer += '待定。', d => d.finalReview.refs.pop(),
    d => d.items[301].body += '有改动。', d => d.items[201].refs.push(77), d => delete d.finalReview];
  for (const [i, change] of cases.entries()) {
    const series = 'short-' + i;
    const before = shortEdition(1), after = shortEdition(2);
    change(after);
    books.record('test', series, before);
    books.edit({ ...args, series, changes });
    books.record('test', series, after);
    inheritEdits(books.db, 'test', series, before, after);
    const [first, next] = books.read('test', series).book.batches;
    assert.equal(first.finalReview.answer, '本地校订');
    assert.equal(next.edited, i === 0);
    assert.equal(next.finalReview?.answer, i === 0 ? '本地校订' : after.finalReview?.answer);
  }
});
